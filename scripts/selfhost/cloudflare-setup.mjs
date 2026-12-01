import { spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { stdin, stderr, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

import {
  appDomains,
  createCloudflareClient,
  decodeTunnelPayload,
  ensureMediaBypassApp,
  findMatchingApps,
  probeMediaBypass,
  readOptionalEnvFile,
  resolveAccountId,
} from "./cloudflare-access.mjs";

const minimalSetupPermissionGroups = JSON.stringify([
  { key: "zone", type: "read" },
  { key: "dns", type: "edit" },
  { key: "zone_settings", type: "edit" },
  { key: "zone_waf", type: "edit" },
  { key: "argotunnel", type: "edit" },
  { key: "access", type: "edit" },
  { key: "access_acct", type: "read" },
]);

export const CLOUDFLARE_MINIMAL_TOKEN_URL =
  `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(minimalSetupPermissionGroups)}` +
  `&name=${encodeURIComponent("Meltiply Self-Host Setup")}`;

const MINIMAL_TOKEN_PERMISSIONS = [
  "Zone -> Zone -> Read",
  "Zone -> DNS -> Edit",
  "Zone -> Zone Settings -> Edit",
  "Zone -> Zone WAF -> Edit",
  "Account -> Cloudflare Tunnel -> Edit",
  "Account -> Access: Apps and Policies -> Edit",
  "Account -> Access: Organizations, Identity Providers, and Groups -> Read",
];

function isAuthError(error) {
  return (
    error?.status === 401 ||
    error?.status === 403 ||
    (Array.isArray(error?.cloudflareErrors) &&
      error.cloudflareErrors.some((entry) => entry?.code === 10000 || entry?.code === 9109))
  );
}

export async function findZoneForHostname(client, hostname, accountId) {
  const labels = hostname.trim().toLowerCase().split(".").filter(Boolean);
  for (let index = 0; index < labels.length - 1; index += 1) {
    const candidate = labels.slice(index).join(".");
    const zones = (await client.listZones(candidate)) ?? [];
    const matched = zones.find(
      (zone) =>
        zone?.name?.toLowerCase() === candidate &&
        (!accountId ||
          !zone?.account?.id ||
          zone.account.id.toLowerCase() === accountId.toLowerCase()),
    );
    if (matched) return matched;
  }
  return undefined;
}

export function mergeTunnelIngress(existingConfig, hostname, serviceUrl) {
  const existingIngress = Array.isArray(existingConfig?.config?.ingress)
    ? existingConfig.config.ingress
    : Array.isArray(existingConfig?.ingress)
      ? existingConfig.ingress
      : [];
  const filtered = existingIngress.filter(
    (rule) =>
      rule &&
      typeof rule === "object" &&
      rule.hostname !== hostname &&
      !(
        rule.hostname === undefined &&
        rule.path === undefined &&
        String(rule.service ?? "").startsWith("http_status:")
      ),
  );
  return {
    config: {
      ...(existingConfig?.config ?? {}),
      ingress: [{ hostname, service: serviceUrl }, ...filtered, { service: "http_status:404" }],
    },
  };
}

export async function ensureTunnel(
  client,
  { accountId, existingTunnelId, hostname, serviceUrl = "http://127.0.0.1:8080", tunnelName },
) {
  const name = tunnelName || `meltiply-${hostname.replace(/[^a-z0-9-]+/gi, "-").toLowerCase()}`;
  let tunnel;
  if (existingTunnelId) {
    tunnel = await client.getTunnel(accountId, existingTunnelId);
  }
  if (!tunnel) {
    const listed = (await client.listTunnels(accountId, name)) ?? [];
    tunnel = listed.find((entry) => entry?.name === name && !entry.deleted_at);
  }

  let action = "reused";
  if (!tunnel) {
    tunnel = await client.createTunnel(accountId, { config_src: "cloudflare", name });
    action = "created";
  }

  let ingressAction = "local_managed";
  if (tunnel.config_src === "cloudflare" || tunnel.remote_config === true) {
    let currentConfig;
    try {
      currentConfig = await client.getTunnelConfig(accountId, tunnel.id);
    } catch {
      currentConfig = {};
    }
    const existingIngress = Array.isArray(currentConfig?.config?.ingress)
      ? currentConfig.config.ingress
      : [];
    const alreadyConfigured = existingIngress.some(
      (rule) => rule?.hostname === hostname && rule?.service === serviceUrl,
    );
    if (alreadyConfigured) {
      ingressAction = "unchanged";
    } else {
      await client.updateTunnelConfig(
        accountId,
        tunnel.id,
        mergeTunnelIngress(currentConfig, hostname, serviceUrl),
      );
      ingressAction = "configured";
    }
  }

  const token = await client.getTunnelToken(accountId, tunnel.id);
  return { action, ingressAction, token, tunnel };
}

export async function ensureTunnelDnsRecord(client, { force = false, hostname, tunnelId, zoneId }) {
  const target = `${tunnelId}.cfargotunnel.com`;
  const existingRecords = (await client.listDnsRecords(zoneId, hostname)) ?? [];
  const exact = existingRecords.find(
    (record) => record?.name?.toLowerCase() === hostname.toLowerCase(),
  );
  if (!exact) {
    const record = await client.createDnsRecord(zoneId, {
      content: target,
      name: hostname,
      proxied: true,
      ttl: 1,
      type: "CNAME",
    });
    return { action: "created", record, target };
  }
  if (
    exact.type === "CNAME" &&
    exact.content?.toLowerCase() === target.toLowerCase() &&
    exact.proxied
  ) {
    return { action: "unchanged", record: exact, target };
  }
  if (!force) {
    return {
      action: "conflict",
      existing: { content: exact.content, id: exact.id, proxied: exact.proxied, type: exact.type },
      target,
    };
  }
  const record = await client.updateDnsRecord(zoneId, exact.id, {
    content: target,
    name: hostname,
    proxied: true,
    ttl: 1,
    type: "CNAME",
  });
  return { action: "updated", record, target };
}

function isDenyEveryonePolicy(policy) {
  return (
    policy?.decision === "deny" &&
    Array.isArray(policy.include) &&
    policy.include.some(
      (rule) => rule && typeof rule === "object" && Object.hasOwn(rule, "everyone"),
    )
  );
}

export async function ensureRootEmailProtection(client, { accountId, email, hostname }) {
  const emails = String(email)
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (emails.length === 0) throw new Error("At least one email is required for --protect-email");

  const policies = (await client.listReusablePolicies(accountId)) ?? [];
  const allowInclude = emails.map((addr) => ({ email: { email: addr } }));
  let allowPolicy = policies.find(
    (policy) =>
      policy?.decision === "allow" &&
      Array.isArray(policy.include) &&
      emails.every((addr) =>
        policy.include.some((rule) => rule?.email?.email?.toLowerCase() === addr),
      ),
  );
  if (!allowPolicy) {
    allowPolicy = await client.createReusablePolicy(accountId, {
      decision: "allow",
      include: allowInclude,
      name: `Meltiply Allow (${emails.join(", ")})`,
    });
  }
  let denyPolicy = policies.find(isDenyEveryonePolicy);
  if (!denyPolicy) {
    denyPolicy = await client.createReusablePolicy(accountId, {
      decision: "deny",
      include: [{ everyone: {} }],
      name: "Meltiply Default Deny",
    });
  }
  const desiredPolicies = [
    { id: allowPolicy.id, precedence: 1 },
    { id: denyPolicy.id, precedence: 2 },
  ];
  const apps = (await client.listAccessApps(accountId)) ?? [];
  const existing = apps.find(
    (app) =>
      app?.type === "self_hosted" &&
      appDomains(app).some((d) => d.toLowerCase() === hostname.toLowerCase()),
  );
  if (existing) {
    const existingIds = (existing.policies ?? []).map((p) => p.id);
    if (existingIds.includes(allowPolicy.id)) {
      return { action: "unchanged", app: existing, emails, policy: allowPolicy };
    }
    const app = await client.updateAccessApp(accountId, existing.id, {
      destinations: existing.destinations ?? [{ type: "public", uri: hostname }],
      domain: existing.domain || hostname,
      name: existing.name || `Meltiply Dashboard (${hostname})`,
      policies: desiredPolicies,
      session_duration: existing.session_duration || "168h",
      type: "self_hosted",
    });
    return { action: "updated", app, emails, policy: allowPolicy };
  }
  const app = await client.createAccessApp(accountId, {
    destinations: [{ type: "public", uri: hostname }],
    domain: hostname,
    name: `Meltiply Dashboard (${hostname})`,
    policies: desiredPolicies,
    session_duration: "168h",
    type: "self_hosted",
  });
  return { action: "created", app, emails, policy: allowPolicy };
}

export async function ensureZoneHardening(client, { hostname, zoneId }) {
  const settingsUpdated = [];
  const skippedPermissions = [];
  for (const [setting, value] of [
    ["always_use_https", "on"],
    ["min_tls_version", "1.2"],
    ["automatic_https_rewrites", "on"],
  ]) {
    try {
      await client.updateZoneSetting(zoneId, setting, value);
      settingsUpdated.push(`${setting}=${value}`);
    } catch (error) {
      if (isAuthError(error)) skippedPermissions.push("Zone -> Zone Settings -> Edit");
      else throw error;
    }
  }

  let rateLimitAction = "skipped";
  const description = `Meltiply auth brute-force guard (${hostname})`;
  const expression = `(http.host eq "${hostname}" and starts_with(http.request.uri.path, "/api/auth/"))`;
  try {
    const ruleset = await client.getRateLimitRuleset(zoneId);
    const existingRules = Array.isArray(ruleset?.rules) ? ruleset.rules : [];
    const alreadyPresent = existingRules.some(
      (rule) => rule?.description === description || rule?.expression === expression,
    );
    if (alreadyPresent) {
      rateLimitAction = "unchanged";
    } else {
      const nextRules = [
        ...existingRules,
        {
          action: "block",
          description,
          enabled: true,
          expression,
          ratelimit: {
            characteristics: ["cf.colo.id", "ip.src"],
            mitigation_timeout: 10,
            period: 10,
            requests_per_period: 15,
          },
        },
      ];
      await client.putRateLimitRuleset(zoneId, { rules: nextRules });
      rateLimitAction = "created";
    }
  } catch (error) {
    if (isAuthError(error)) skippedPermissions.push("Zone -> Zone WAF -> Edit");
    else rateLimitAction = `skipped (${error.message})`;
  }

  return {
    missingPermissions: [...new Set(skippedPermissions)],
    rateLimitAction,
    settingsUpdated,
  };
}

export function updateDotEnvContent(existingContent, updates) {
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  if (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const pending = new Map(Object.entries(updates).filter(([, value]) => value !== undefined));
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#") && line.includes("=")) {
      const key = line.slice(0, line.indexOf("=")).trim();
      if (pending.has(key)) {
        out.push(`${key}=${pending.get(key)}`);
        pending.delete(key);
        continue;
      }
    }
    out.push(line);
  }
  for (const [key, value] of pending.entries()) {
    out.push(`${key}=${value}`);
  }
  return `${out.join("\n")}\n`;
}

export async function writeEnvValues(envFile, updates) {
  const resolved = resolve(envFile);
  await mkdir(dirname(resolved), { recursive: true });
  let existing = "";
  try {
    existing = await readFile(resolved, "utf8");
  } catch (error) {
    if (!error || typeof error !== "object" || error.code !== "ENOENT") throw error;
  }
  const next = updateDotEnvContent(existing, updates);
  const tempPath = `${resolved}.tmp.${process.pid}`;
  await writeFile(tempPath, next, { mode: 0o600 });
  await chmod(tempPath, 0o600);
  await rename(tempPath, resolved);
}

async function inspectAccountCapabilities(client, { accountId, hostname }) {
  const report = {
    accessApps: { ok: false },
    dnsRecords: { ok: false },
    tunnels: { ok: false },
    zone: { ok: false },
  };
  let zone;
  try {
    zone = await findZoneForHostname(client, hostname, accountId);
    report.zone = zone ? { id: zone.id, name: zone.name, ok: true } : { ok: true };
  } catch (error) {
    report.zone = { error: error.message, ok: false, missingPermission: isAuthError(error) };
  }
  if (zone?.id) {
    try {
      const records = (await client.listDnsRecords(zone.id, hostname)) ?? [];
      report.dnsRecords = { count: records.length, ok: true, records };
    } catch (error) {
      report.dnsRecords = {
        error: error.message,
        ok: false,
        missingPermission: isAuthError(error),
      };
    }
  }
  try {
    const tunnels = (await client.listTunnels(accountId)) ?? [];
    report.tunnels = {
      count: tunnels.length,
      ok: true,
      tunnels: tunnels.map((t) => ({
        config_src: t.config_src,
        id: t.id,
        name: t.name,
        status: t.status,
      })),
    };
  } catch (error) {
    report.tunnels = { error: error.message, ok: false, missingPermission: isAuthError(error) };
  }
  try {
    const apps = (await client.listAccessApps(accountId)) ?? [];
    report.accessApps = {
      matching: findMatchingApps(apps, hostname).map((app) => ({
        domains: appDomains(app),
        id: app.id,
        name: app.name,
        type: app.type,
      })),
      ok: true,
      total: apps.length,
    };
  } catch (error) {
    report.accessApps = { error: error.message, ok: false, missingPermission: isAuthError(error) };
  }
  return report;
}

export async function runCloudflareSetup(
  client,
  {
    accountId,
    bypassMedia = true,
    existingTunnelId,
    forceDns = false,
    hardenZone = false,
    hostname,
    protectEmail,
    tunnelName,
    writeEnv,
  },
) {
  const missingPermissions = [];
  let zone;
  try {
    zone = await findZoneForHostname(client, hostname, accountId);
  } catch (error) {
    if (isAuthError(error)) missingPermissions.push("Zone -> Zone -> Read");
    else throw error;
  }

  let tunnelResult;
  try {
    tunnelResult = await ensureTunnel(client, {
      accountId,
      existingTunnelId,
      hostname,
      tunnelName,
    });
  } catch (error) {
    if (isAuthError(error)) missingPermissions.push("Account -> Cloudflare Tunnel -> Edit");
    else throw error;
  }

  let dnsResult;
  if (zone?.id && tunnelResult?.tunnel?.id) {
    try {
      dnsResult = await ensureTunnelDnsRecord(client, {
        force: forceDns,
        hostname,
        tunnelId: tunnelResult.tunnel.id,
        zoneId: zone.id,
      });
    } catch (error) {
      if (isAuthError(error)) missingPermissions.push("Zone -> DNS -> Edit");
      else throw error;
    }
  }

  let rootAccessResult;
  if (protectEmail) {
    try {
      rootAccessResult = await ensureRootEmailProtection(client, {
        accountId,
        email: protectEmail,
        hostname,
      });
    } catch (error) {
      if (isAuthError(error))
        missingPermissions.push("Account -> Access: Apps and Policies -> Edit");
      else throw error;
    }
  }

  let mediaBypassResult;
  if (bypassMedia) {
    try {
      mediaBypassResult = await ensureMediaBypassApp(client, { accountId, hostname });
    } catch (error) {
      if (isAuthError(error))
        missingPermissions.push("Account -> Access: Apps and Policies -> Edit");
      else throw error;
    }
  }

  let zoneHardeningResult;
  if (hardenZone && zone?.id) {
    zoneHardeningResult = await ensureZoneHardening(client, { hostname, zoneId: zone.id });
    missingPermissions.push(...zoneHardeningResult.missingPermissions);
  }

  if (writeEnv && tunnelResult?.token) {
    await writeEnv({
      APP_URL: `https://${hostname}`,
      CLOUDFLARED_TUNNEL_TOKEN: tunnelResult.token,
    });
  }

  return {
    accountId,
    dns: dnsResult,
    hostname,
    mediaBypass: mediaBypassResult,
    missingPermissions: [...new Set(missingPermissions)],
    rootAccess: rootAccessResult,
    tunnel: tunnelResult
      ? {
          action: tunnelResult.action,
          configSrc: tunnelResult.tunnel.config_src,
          id: tunnelResult.tunnel.id,
          ingressAction: tunnelResult.ingressAction,
          name: tunnelResult.tunnel.name,
        }
      : undefined,
    zone: zone ? { id: zone.id, name: zone.name } : undefined,
    zoneHardening: zoneHardeningResult,
  };
}

function parseArgs(argv) {
  const args = {
    apply: false,
    bypassMedia: true,
    envFile: ".env.selfhost",
    forceDns: false,
    hardenZone: false,
    help: false,
    inspect: false,
    json: false,
    tokenFile: ".env.cf",
    tokenUrl: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--apply") args.apply = true;
    else if (arg === "--inspect") args.inspect = true;
    else if (arg === "--force-dns") args.forceDns = true;
    else if (arg === "--harden-zone") args.hardenZone = true;
    else if (arg === "--no-bypass-media") args.bypassMedia = false;
    else if (arg === "--json") args.json = true;
    else if (arg === "--token-url") args.tokenUrl = true;
    else if (arg === "--env-file") args.envFile = argv[++index] ?? "";
    else if (arg === "--token-file") args.tokenFile = argv[++index] ?? "";
    else if (arg === "--account-id") args.accountId = argv[++index] ?? "";
    else if (arg === "--app-url") args.appUrl = argv[++index] ?? "";
    else if (arg === "--tunnel-name") args.tunnelName = argv[++index] ?? "";
    else if (arg === "--protect-email") args.protectEmail = argv[++index] ?? "";
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function usageText() {
  return [
    "usage: node scripts/selfhost/cloudflare-setup.mjs [--inspect | --apply] [options]",
    "",
    "Sets up Cloudflare Tunnel, DNS CNAME, Zero Trust Access protection (optional),",
    "/api/v1/provider-media/* Bypass, and .env.selfhost using a Cloudflare API token,",
    "then prints the narrow least-privilege token template to replace broad tokens.",
    "",
    "Options:",
    "  --inspect                 Inspect account, zone, tunnel, DNS, Access apps, and token scopes",
    "  --apply                   Provision/reconcile Tunnel, DNS, Access bypass, and .env.selfhost",
    "  --app-url <url>           Public base URL (for example https://dev.meltiply.com)",
    "  --tunnel-name <name>      Custom Cloudflare Tunnel name",
    "  --protect-email <emails>  Lock down dashboard root in Zero Trust (comma-separated emails)",
    "  --harden-zone             Enable Always HTTPS, TLS 1.2+, and /api/auth/ rate limiting",
    "  --no-bypass-media         Skip creating the /api/v1/provider-media/* bypass rule",
    "  --force-dns               Update an existing non-matching DNS record for the hostname",
    "  --env-file <path>         Self-host env file (default: .env.selfhost)",
    "  --token-file <path>       Cloudflare token env file (default: .env.cf)",
    "  --account-id <id>         Override Cloudflare account ID",
    "  --token-url               Print the minimal least-privilege Cloudflare API token link",
    "  --json                    Output JSON summary",
  ].join("\n");
}

async function promptText(question) {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    stdout.write(`${usageText()}\n`);
    return;
  }
  if (args.tokenUrl) {
    stdout.write(`${CLOUDFLARE_MINIMAL_TOKEN_URL}\n`);
    return;
  }

  const selfhostEnv = await readOptionalEnvFile(args.envFile);
  const cfEnv = await readOptionalEnvFile(args.tokenFile);
  let appUrl = args.appUrl || selfhostEnv.APP_URL || process.env.APP_URL;
  if (!appUrl && stdin.isTTY && !args.json) {
    appUrl = await promptText("Public base URL (for example https://app.example.com): ");
  }
  if (!appUrl) {
    throw new Error(`APP_URL not found in ${args.envFile}; pass --app-url https://your-domain.`);
  }
  const hostname = new URL(appUrl).hostname;

  const apiToken =
    cfEnv.CF_ACCESS_API_TOKEN ||
    cfEnv.CLOUDFLARE_API_TOKEN ||
    process.env.CF_ACCESS_API_TOKEN ||
    process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) {
    stderr.write(
      [
        `No Cloudflare API token found (checked ${args.tokenFile}, CF_ACCESS_API_TOKEN, CLOUDFLARE_API_TOKEN).`,
        "",
        "Minimal least-privilege permissions needed for automated setup:",
        ...MINIMAL_TOKEN_PERMISSIONS.map((line) => `  - ${line}`),
        "",
        "Pre-filled Cloudflare API token link:",
        `  ${CLOUDFLARE_MINIMAL_TOKEN_URL}`,
        "",
        `Save into ${args.tokenFile} (chmod 600):`,
        `  (umask 077 && printf 'CLOUDFLARE_API_TOKEN=PASTE_TOKEN_HERE\\n' > ${args.tokenFile})`,
      ].join("\n") + "\n",
    );
    process.exitCode = 1;
    return;
  }

  const tunnelPayload = decodeTunnelPayload(
    selfhostEnv.CLOUDFLARED_TUNNEL_TOKEN || process.env.CLOUDFLARED_TUNNEL_TOKEN,
  );
  const tunnelAccountId =
    typeof tunnelPayload?.a === "string" ? tunnelPayload.a.toLowerCase() : undefined;
  const existingTunnelId = typeof tunnelPayload?.t === "string" ? tunnelPayload.t : undefined;

  const client = createCloudflareClient({ apiToken });
  const explicitAccountId =
    args.accountId || cfEnv.CF_ACCESS_ACCOUNT_ID || process.env.CF_ACCESS_ACCOUNT_ID;
  const accountId = await resolveAccountId(client, { explicitAccountId, tunnelAccountId });

  if (!args.apply && (args.inspect || !stdin.isTTY || args.json)) {
    const inspection = await inspectAccountCapabilities(client, { accountId, hostname });
    const probe = await probeMediaBypass(appUrl);
    if (args.json) {
      stdout.write(
        `${JSON.stringify({
          accountId,
          hostname,
          inspection,
          minimalTokenPermissions: MINIMAL_TOKEN_PERMISSIONS,
          minimalTokenUrl: CLOUDFLARE_MINIMAL_TOKEN_URL,
          probe,
        })}\n`,
      );
      return;
    }
    stdout.write(
      [
        `Account: ${accountId}`,
        `Hostname: ${hostname}`,
        `Zone lookup: ${inspection.zone.ok ? inspection.zone.name || "not found in account" : `blocked (${inspection.zone.error})`}`,
        `DNS records: ${inspection.dnsRecords.ok ? `${inspection.dnsRecords.count} found` : inspection.dnsRecords.error || "skipped"}`,
        `Tunnels: ${inspection.tunnels.ok ? `${inspection.tunnels.count} found` : inspection.tunnels.error}`,
        `Access apps matching host: ${inspection.accessApps.ok ? inspection.accessApps.matching.length : inspection.accessApps.error}`,
        `Media probe (${probe.url}): HTTP ${probe.status}${probe.blockedByAccess ? " (blocked by Access)" : ""}`,
        "",
        "Least-privilege permissions to keep on a narrowed token:",
        ...MINIMAL_TOKEN_PERMISSIONS.map((line) => `  - ${line}`),
        `Narrow token link:\n  ${CLOUDFLARE_MINIMAL_TOKEN_URL}`,
      ].join("\n") + "\n",
    );
    return;
  }

  if (!args.apply && stdin.isTTY) {
    const answer = await promptText(
      `Provision Cloudflare Tunnel, DNS, and Access bypass for ${hostname} into ${args.envFile}? [Y/n]: `,
    );
    if (answer && !/^y(es)?$/i.test(answer)) return;
  }

  const configurePath = resolve(import.meta.dirname, "configure.mjs");
  const hasEnvFile = Boolean(selfhostEnv.BETTER_AUTH_SECRET);
  if (!hasEnvFile) {
    const generated = spawnSync(process.execPath, [configurePath], {
      env: { ...process.env, SELFHOST_ENV_FILE: args.envFile },
      stdio: "inherit",
    });
    if (generated.status !== 0) {
      throw new Error(`configure.mjs exited with status ${generated.status}`);
    }
  }

  const summary = await runCloudflareSetup(client, {
    accountId,
    bypassMedia: args.bypassMedia,
    existingTunnelId,
    forceDns: args.forceDns,
    hardenZone: args.hardenZone,
    hostname,
    protectEmail: args.protectEmail,
    tunnelName: args.tunnelName,
    writeEnv: (updates) => writeEnvValues(args.envFile, updates),
  });
  const postProbe = await probeMediaBypass(appUrl);

  if (args.json) {
    stdout.write(
      `${JSON.stringify({
        minimalTokenPermissions: MINIMAL_TOKEN_PERMISSIONS,
        minimalTokenUrl: CLOUDFLARE_MINIMAL_TOKEN_URL,
        postProbe,
        summary,
      })}\n`,
    );
    return;
  }

  stdout.write(
    [
      `Account: ${summary.accountId}`,
      `Zone: ${summary.zone ? `${summary.zone.name} (${summary.zone.id})` : "unavailable"}`,
      `Tunnel: ${summary.tunnel ? `${summary.tunnel.name} (${summary.tunnel.id}) [${summary.tunnel.action}, ingress=${summary.tunnel.ingressAction}]` : "skipped"}`,
      `DNS: ${summary.dns ? `${summary.dns.action} -> ${summary.dns.target}` : "skipped"}`,
      `Dashboard Access lock: ${summary.rootAccess ? `${summary.rootAccess.action} (${summary.rootAccess.emails.join(", ")})` : "unchanged/skipped"}`,
      `Media bypass: ${summary.mediaBypass ? `${summary.mediaBypass.bypassDomain} [${summary.mediaBypass.action}]` : "skipped"}`,
      ...(summary.zoneHardening
        ? [
            `Zone TLS/HTTPS: ${summary.zoneHardening.settingsUpdated.join(", ") || "skipped"}`,
            `Auth rate limit: ${summary.zoneHardening.rateLimitAction}`,
          ]
        : []),
      `Probe ${postProbe.url}: HTTP ${postProbe.status}${postProbe.blockedByAccess ? " (propagating — retry in a few seconds)" : " (bypass active)"}`,
      ...(summary.missingPermissions.length > 0
        ? [
            "",
            "Some steps were skipped due to missing token permissions:",
            ...summary.missingPermissions.map((perm) => `  - ${perm}`),
          ]
        : []),
      "",
      "Token narrowing:",
      "If you used a broad/full token for initial setup, delete or revoke it now and replace it with a token holding only:",
      ...MINIMAL_TOKEN_PERMISSIONS.map((line) => `  - ${line}`),
      `  ${CLOUDFLARE_MINIMAL_TOKEN_URL}`,
    ].join("\n") + "\n",
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await main();
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
