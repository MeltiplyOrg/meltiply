import { readFile } from "node:fs/promises";
import { stdin, stderr, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

const accountIdPattern = /^[0-9a-f]{32}$/i;
const tokenPermissionGroups = JSON.stringify([
  { key: "access", type: "edit" },
  { key: "access_acct", type: "read" },
]);

export const CLOUDFLARE_TOKEN_TEMPLATE_URL =
  `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(tokenPermissionGroups)}` +
  `&name=${encodeURIComponent("Meltiply Zero Trust Setup")}`;

export function parseDotEnv(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function decodeTunnelPayload(rawToken) {
  if (!rawToken || typeof rawToken !== "string") return undefined;
  const parts = rawToken.trim().split(/\s+/);
  const token = parts.at(-1);
  if (!token) return undefined;
  try {
    const normalized = token.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const parsed = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function decodeTunnelAccountId(rawToken) {
  const parsed = decodeTunnelPayload(rawToken);
  return typeof parsed?.a === "string" && accountIdPattern.test(parsed.a)
    ? parsed.a.toLowerCase()
    : undefined;
}

function stripDomainHost(domainOrPattern) {
  const trimmed = String(domainOrPattern ?? "")
    .trim()
    .replace(/^https?:\/\//i, "");
  const slash = trimmed.indexOf("/");
  const hostPort = (slash === -1 ? trimmed : trimmed.slice(0, slash)).toLowerCase();
  const colon = hostPort.indexOf(":");
  return colon === -1 ? hostPort : hostPort.slice(0, colon);
}

export function matchesHost(domainOrPattern, hostname) {
  const patternHost = stripDomainHost(domainOrPattern);
  const target = hostname.trim().toLowerCase();
  if (!patternHost || !target) return false;
  if (patternHost === "*" || patternHost === target) return true;
  if (patternHost.startsWith("*.")) {
    const suffix = patternHost.slice(2);
    return target === suffix || target.endsWith(`.${suffix}`);
  }
  return false;
}

export function appDomains(app) {
  const values = [];
  if (typeof app?.domain === "string" && app.domain.trim()) values.push(app.domain.trim());
  if (Array.isArray(app?.self_hosted_domains)) {
    for (const domain of app.self_hosted_domains) {
      if (typeof domain === "string" && domain.trim() && !values.includes(domain.trim())) {
        values.push(domain.trim());
      }
    }
  }
  return values;
}

export function appCoversBypassPath(app, bypassDomain) {
  if (app?.type !== "self_hosted") return false;
  const normalizedTarget = bypassDomain.trim().toLowerCase();
  return appDomains(app).some((entry) => entry.toLowerCase() === normalizedTarget);
}

export function findMatchingApps(apps, hostname) {
  return apps.filter((app) => appDomains(app).some((entry) => matchesHost(entry, hostname)));
}

function isBypassEveryonePolicy(policy) {
  if (!policy || policy.decision !== "bypass") return false;
  if (!Array.isArray(policy.include) || policy.include.length === 0) return false;
  if (Array.isArray(policy.exclude) && policy.exclude.length > 0) return false;
  if (Array.isArray(policy.require) && policy.require.length > 0) return false;
  return policy.include.some(
    (rule) => rule && typeof rule === "object" && Object.hasOwn(rule, "everyone"),
  );
}

export function createCloudflareClient({
  apiToken,
  fetchImpl = fetch,
  baseUrl = "https://api.cloudflare.com/client/v4",
}) {
  async function request(path, init = {}) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Cloudflare API returned non-JSON HTTP ${response.status}`);
    }
    if (!response.ok || data?.success === false) {
      const messages = Array.isArray(data?.errors)
        ? data.errors
            .map((err) => `${err.code ?? response.status}: ${err.message ?? "error"}`)
            .join("; ")
        : `HTTP ${response.status}`;
      const error = new Error(`Cloudflare API error on ${path}: ${messages}`);
      error.status = response.status;
      error.cloudflareErrors = data?.errors ?? [];
      throw error;
    }
    return data.result;
  }

  return {
    createAccessApp: (accountId, payload) =>
      request(`/accounts/${accountId}/access/apps`, {
        body: JSON.stringify(payload),
        method: "POST",
      }),
    createDnsRecord: (zoneId, payload) =>
      request(`/zones/${zoneId}/dns_records`, {
        body: JSON.stringify(payload),
        method: "POST",
      }),
    createReusablePolicy: (accountId, payload) =>
      request(`/accounts/${accountId}/access/policies`, {
        body: JSON.stringify(payload),
        method: "POST",
      }),
    createTunnel: (accountId, payload) =>
      request(`/accounts/${accountId}/cfd_tunnel`, {
        body: JSON.stringify(payload),
        method: "POST",
      }),
    getRateLimitRuleset: async (zoneId) => {
      try {
        return await request(`/zones/${zoneId}/rulesets/phases/http_ratelimit/entrypoint`);
      } catch (error) {
        if (error?.status === 404) return { rules: [] };
        throw error;
      }
    },
    getTunnel: (accountId, tunnelId) => request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}`),
    getTunnelConfig: (accountId, tunnelId) =>
      request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`),
    getTunnelToken: (accountId, tunnelId) =>
      request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`),
    listAccessApps: (accountId) => request(`/accounts/${accountId}/access/apps`),
    listAccounts: () => request("/accounts"),
    listDnsRecords: (zoneId, name) =>
      request(`/zones/${zoneId}/dns_records?${new URLSearchParams({ name }).toString()}`),
    listReusablePolicies: (accountId) => request(`/accounts/${accountId}/access/policies`),
    listTunnels: (accountId, name) => {
      const params = new URLSearchParams({ is_deleted: "false" });
      if (name) params.set("name", name);
      return request(`/accounts/${accountId}/cfd_tunnel?${params.toString()}`);
    },
    listZones: (name) =>
      request(name ? `/zones?${new URLSearchParams({ name }).toString()}` : "/zones"),
    putRateLimitRuleset: (zoneId, payload) =>
      request(`/zones/${zoneId}/rulesets/phases/http_ratelimit/entrypoint`, {
        body: JSON.stringify(payload),
        method: "PUT",
      }),
    updateAccessApp: (accountId, appId, payload) =>
      request(`/accounts/${accountId}/access/apps/${appId}`, {
        body: JSON.stringify(payload),
        method: "PUT",
      }),
    updateDnsRecord: (zoneId, recordId, payload) =>
      request(`/zones/${zoneId}/dns_records/${recordId}`, {
        body: JSON.stringify(payload),
        method: "PUT",
      }),
    updateTunnelConfig: (accountId, tunnelId, payload) =>
      request(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
        body: JSON.stringify(payload),
        method: "PUT",
      }),
    updateZoneSetting: (zoneId, setting, value) =>
      request(`/zones/${zoneId}/settings/${setting}`, {
        body: JSON.stringify({ value }),
        method: "PATCH",
      }),
  };
}

async function findOrCreateBypassPolicy(client, accountId) {
  const existing = (await client.listReusablePolicies(accountId)) ?? [];
  const matched = existing.find(isBypassEveryonePolicy);
  if (matched) return { created: false, policy: matched };
  const policy = await client.createReusablePolicy(accountId, {
    decision: "bypass",
    include: [{ everyone: {} }],
    name: "Meltiply Bypass Everyone",
  });
  return { created: true, policy };
}

export async function ensureMediaBypassApp(
  client,
  { accountId, hostname, pathPattern = "api/v1/provider-media/*" },
) {
  const normalizedPath = pathPattern.replace(/^\/+/, "");
  const bypassDomain = `${hostname.trim().toLowerCase()}/${normalizedPath}`;
  const { created: policyCreated, policy } = await findOrCreateBypassPolicy(client, accountId);
  const allApps = (await client.listAccessApps(accountId)) ?? [];
  const matchingApps = findMatchingApps(allApps, hostname);
  const existing = allApps.find((app) => appCoversBypassPath(app, bypassDomain));

  if (existing) {
    const attached = Array.isArray(existing.policies) ? existing.policies : [];
    const alreadyAttached =
      attached.length === 1 && attached[0]?.id === policy.id && attached[0]?.reusable !== false;
    if (alreadyAttached) {
      return {
        action: "unchanged",
        app: existing,
        bypassDomain,
        matchingApps,
        policy,
        policyCreated,
      };
    }
    const app = await client.updateAccessApp(accountId, existing.id, {
      destinations: [{ type: "public", uri: bypassDomain }],
      domain: bypassDomain,
      name: existing.name || `Meltiply Media Bypass (${hostname})`,
      policies: [{ id: policy.id, precedence: 1 }],
      session_duration: existing.session_duration || "24h",
      type: "self_hosted",
    });
    return {
      action: "updated",
      app,
      bypassDomain,
      matchingApps,
      policy,
      policyCreated,
    };
  }

  const app = await client.createAccessApp(accountId, {
    destinations: [{ type: "public", uri: bypassDomain }],
    domain: bypassDomain,
    name: `Meltiply Media Bypass (${hostname})`,
    policies: [{ id: policy.id, precedence: 1 }],
    session_duration: "24h",
    type: "self_hosted",
  });
  return {
    action: "created",
    app,
    bypassDomain,
    matchingApps,
    policy,
    policyCreated,
  };
}

function isCloudflareAccessUrl(location, baseUrl) {
  if (!location) return false;
  try {
    const hostname = new URL(location, baseUrl).hostname.replace(/\.$/, "");
    return hostname === "cloudflareaccess.com" || hostname.endsWith(".cloudflareaccess.com");
  } catch {
    return false;
  }
}

export async function probeMediaBypass(appUrl, fetchImpl = fetch) {
  const probeUrl = new URL("/api/v1/provider-media/test", appUrl).href;
  const response = await fetchImpl(probeUrl, { method: "GET", redirect: "manual" });
  const location = response.headers.get("location") ?? "";
  const blockedByAccess = response.status === 302 && isCloudflareAccessUrl(location, probeUrl);
  return {
    blockedByAccess,
    location: blockedByAccess ? location : undefined,
    ok: !blockedByAccess && response.status === 403,
    status: response.status,
    url: probeUrl,
  };
}

export async function resolveAccountId(client, { explicitAccountId, tunnelAccountId }) {
  if (explicitAccountId) return explicitAccountId.toLowerCase();
  if (tunnelAccountId) return tunnelAccountId.toLowerCase();
  const accounts = (await client.listAccounts()) ?? [];
  if (accounts.length === 1 && accounts[0]?.id) return accounts[0].id.toLowerCase();
  if (accounts.length === 0) {
    throw new Error(
      "Could not auto-detect Cloudflare Account ID. Set CF_ACCESS_ACCOUNT_ID or pass --account-id.",
    );
  }
  const choices = accounts
    .map((account) => `${account.name ?? "unnamed"} (${account.id})`)
    .join(", ");
  throw new Error(`Multiple Cloudflare accounts found (${choices}). Pass --account-id.`);
}

export async function readOptionalEnvFile(filePath) {
  try {
    return parseDotEnv(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return {};
    throw error;
  }
}

function parseArgs(argv) {
  const args = {
    apply: false,
    envFile: ".env.selfhost",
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
    else if (arg === "--json") args.json = true;
    else if (arg === "--token-url") args.tokenUrl = true;
    else if (arg === "--env-file") args.envFile = argv[++index] ?? "";
    else if (arg === "--token-file") args.tokenFile = argv[++index] ?? "";
    else if (arg === "--account-id") args.accountId = argv[++index] ?? "";
    else if (arg === "--app-url") args.appUrl = argv[++index] ?? "";
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function usageText() {
  return [
    "usage: node scripts/selfhost/cloudflare-access.mjs [--inspect | --apply] [options]",
    "",
    "Inspects Cloudflare Zero Trust Access applications blocking <APP_URL> and",
    "optionally configures a path-scoped Bypass rule for /api/v1/provider-media/*.",
    "",
    "Options:",
    "  --inspect              Show matching Zero Trust Access apps and probe /api/v1/provider-media/test (default)",
    "  --apply                Create/update reusable Bypass Everyone policy + <host>/api/v1/provider-media/* app",
    "  --env-file <path>      Self-host env file (default: .env.selfhost)",
    "  --token-file <path>    Cloudflare token env file (default: .env.cf)",
    "  --account-id <id>      Override Cloudflare account ID",
    "  --app-url <url>        Override APP_URL",
    "  --token-url            Print the 1-click Cloudflare API token creation link",
    "  --json                 Output JSON summary",
    "",
    "Environment variables (checked in order): CF_ACCESS_API_TOKEN, CLOUDFLARE_API_TOKEN.",
    `1-click API token template:\n  ${CLOUDFLARE_TOKEN_TEMPLATE_URL}`,
  ].join("\n");
}

function formatAppSummary(app) {
  const policies = Array.isArray(app.policies)
    ? app.policies.map((policy) => `${policy.name ?? policy.id} (${policy.decision ?? "linked"})`)
    : [];
  return `- ${app.name ?? app.id} | type=${app.type} | domains=${appDomains(app).join(", ")} | policies=${policies.join("; ") || "none"}`;
}

async function promptChoice(question) {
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
    stdout.write(`${CLOUDFLARE_TOKEN_TEMPLATE_URL}\n`);
    return;
  }

  const selfhostEnv = await readOptionalEnvFile(args.envFile);
  const cfEnv = await readOptionalEnvFile(args.tokenFile);
  const appUrl = args.appUrl || selfhostEnv.APP_URL || process.env.APP_URL;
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
    const probe = await probeMediaBypass(appUrl);
    if (args.json) {
      stdout.write(
        `${JSON.stringify({ configured: false, hostname, probe, tokenTemplateUrl: CLOUDFLARE_TOKEN_TEMPLATE_URL })}\n`,
      );
      return;
    }
    stderr.write(
      [
        `No Cloudflare Access API token found (checked ${args.tokenFile}, CF_ACCESS_API_TOKEN, CLOUDFLARE_API_TOKEN).`,
        "",
        `Current probe of ${probe.url}: HTTP ${probe.status}${probe.blockedByAccess ? " (redirected to Cloudflare Access login)" : ""}`,
        "",
        "Quick setup:",
        `1. Open this pre-filled link to create a scoped Cloudflare API token:`,
        `   ${CLOUDFLARE_TOKEN_TEMPLATE_URL}`,
        `2. Save it into ${args.tokenFile} (chmod 600):`,
        `   CF_ACCESS_API_TOKEN=<your_token>`,
        `3. Re-run: node scripts/selfhost/cloudflare-access.mjs --apply`,
      ].join("\n") + "\n",
    );
    process.exitCode = 1;
    return;
  }

  const client = createCloudflareClient({ apiToken });
  const explicitAccountId =
    args.accountId || cfEnv.CF_ACCESS_ACCOUNT_ID || process.env.CF_ACCESS_ACCOUNT_ID;
  const tunnelAccountId = decodeTunnelAccountId(
    selfhostEnv.CLOUDFLARED_TUNNEL_TOKEN || process.env.CLOUDFLARED_TUNNEL_TOKEN,
  );
  const accountId = await resolveAccountId(client, { explicitAccountId, tunnelAccountId });

  let shouldApply = args.apply;
  const allApps = (await client.listAccessApps(accountId)) ?? [];
  const matchingApps = findMatchingApps(allApps, hostname);
  const preProbe = await probeMediaBypass(appUrl);

  if (!args.apply && !args.inspect && stdin.isTTY && !args.json) {
    stdout.write(
      `Account: ${accountId}\nTarget hostname: ${hostname}\nMatching Zero Trust apps:\n`,
    );
    if (matchingApps.length === 0) stdout.write("  (none)\n");
    else for (const app of matchingApps) stdout.write(`  ${formatAppSummary(app)}\n`);
    stdout.write(
      `\nProbe ${preProbe.url}: HTTP ${preProbe.status}${preProbe.blockedByAccess ? " (blocked by Cloudflare Access)" : ""}\n`,
    );
    const answer = await promptChoice(
      `\nEnsure Zero Trust Bypass rule for ${hostname}/api/v1/provider-media/* now? [Y/n]: `,
    );
    shouldApply = answer === "" || /^y(es)?$/i.test(answer);
  }

  let applied;
  let postProbe = preProbe;
  if (shouldApply) {
    applied = await ensureMediaBypassApp(client, { accountId, hostname });
    postProbe = await probeMediaBypass(appUrl);
  }

  if (args.json) {
    stdout.write(
      `${JSON.stringify({
        accountId,
        applied: applied
          ? {
              action: applied.action,
              appId: applied.app?.id,
              bypassDomain: applied.bypassDomain,
              policyCreated: applied.policyCreated,
              policyId: applied.policy?.id,
            }
          : undefined,
        hostname,
        matchingApps: matchingApps.map((app) => ({
          domains: appDomains(app),
          id: app.id,
          name: app.name,
          type: app.type,
        })),
        postProbe,
        preProbe,
      })}\n`,
    );
    return;
  }

  if (!shouldApply) {
    stdout.write(`Account: ${accountId}\nHostname: ${hostname}\nMatching Access apps:\n`);
    if (matchingApps.length === 0) stdout.write("  (none)\n");
    else for (const app of matchingApps) stdout.write(`  ${formatAppSummary(app)}\n`);
    stdout.write(
      `Probe ${preProbe.url}: HTTP ${preProbe.status}${preProbe.blockedByAccess ? " (blocked by Cloudflare Access)" : ""}\n`,
    );
    return;
  }

  stdout.write(
    [
      `Policy: ${applied.policy.name} (${applied.policy.id}) [${applied.policyCreated ? "created" : "reused"}]`,
      `App: ${applied.bypassDomain} (${applied.app.id}) [${applied.action}]`,
      `Probe ${postProbe.url}: HTTP ${postProbe.status}${postProbe.blockedByAccess ? " (still redirected — allow a few seconds for edge propagation and re-test)" : " (bypass active)"}`,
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
