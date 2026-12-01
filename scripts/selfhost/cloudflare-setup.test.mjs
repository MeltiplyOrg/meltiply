import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  CLOUDFLARE_MINIMAL_TOKEN_URL,
  ensureRootEmailProtection,
  ensureTunnel,
  ensureTunnelDnsRecord,
  ensureZoneHardening,
  findZoneForHostname,
  mergeTunnelIngress,
  runCloudflareSetup,
  updateDotEnvContent,
  writeEnvValues,
} from "./cloudflare-setup.mjs";

test("walks hostname labels to match Cloudflare zone", async () => {
  const seen = [];
  const zone = await findZoneForHostname(
    {
      listZones: async (name) => {
        seen.push(name);
        return name === "meltiply.com"
          ? [
              {
                account: { id: "6553d58b06a5f8d493c6860c59e66fe5" },
                id: "zone-1",
                name: "meltiply.com",
              },
            ]
          : [];
      },
    },
    "sub.dev.meltiply.com",
    "6553d58b06a5f8d493c6860c59e66fe5",
  );
  assert.deepEqual(seen, ["sub.dev.meltiply.com", "dev.meltiply.com", "meltiply.com"]);
  assert.equal(zone?.id, "zone-1");
});

test("merges tunnel ingress ahead of 404 catch-all without dropping existing hosts", () => {
  const merged = mergeTunnelIngress(
    {
      config: {
        ingress: [
          { hostname: "other.meltiply.com", service: "http://127.0.0.1:9000" },
          { hostname: "dev.meltiply.com", service: "http://old:80" },
          { service: "http_status:404" },
        ],
      },
    },
    "dev.meltiply.com",
    "http://127.0.0.1:8080",
  );
  assert.deepEqual(merged.config.ingress, [
    { hostname: "dev.meltiply.com", service: "http://127.0.0.1:8080" },
    { hostname: "other.meltiply.com", service: "http://127.0.0.1:9000" },
    { service: "http_status:404" },
  ]);
});

test("creates remotely-managed tunnel, configures ingress, DNS CNAME, and media bypass", async () => {
  const calls = [];
  const writtenEnv = {};
  const fakeClient = {
    listZones: async (name) =>
      name === "meltiply.com"
        ? [{ account: { id: "acc-1" }, id: "zone-1", name: "meltiply.com" }]
        : [],
    listTunnels: async () => [],
    createTunnel: async (_acc, payload) => {
      calls.push(["createTunnel", payload]);
      return { config_src: "cloudflare", id: "tun-1", name: payload.name };
    },
    getTunnelConfig: async () => ({ config: { ingress: [] } }),
    updateTunnelConfig: async (_acc, _id, payload) => {
      calls.push(["updateTunnelConfig", payload]);
      return payload;
    },
    getTunnelToken: async () => "tunnel-token-xyz",
    listDnsRecords: async () => [],
    createDnsRecord: async (_zone, payload) => {
      calls.push(["createDns", payload]);
      return { id: "dns-1", ...payload };
    },
    listReusablePolicies: async () => [],
    createReusablePolicy: async (_acc, payload) => ({ id: "pol-1", ...payload }),
    listAccessApps: async () => [],
    createAccessApp: async (_acc, payload) => {
      calls.push(["createApp", payload]);
      return { id: "app-1", ...payload };
    },
  };

  const summary = await runCloudflareSetup(fakeClient, {
    accountId: "acc-1",
    hostname: "app.meltiply.com",
    writeEnv: async (values) => Object.assign(writtenEnv, values),
  });

  assert.equal(summary.tunnel.action, "created");
  assert.equal(summary.tunnel.ingressAction, "configured");
  assert.equal(summary.dns.action, "created");
  assert.equal(summary.dns.target, "tun-1.cfargotunnel.com");
  assert.equal(summary.mediaBypass.action, "created");
  assert.deepEqual(writtenEnv, {
    APP_URL: "https://app.meltiply.com",
    CLOUDFLARED_TUNNEL_TOKEN: "tunnel-token-xyz",
  });
  assert.equal(calls.find(([kind]) => kind === "createTunnel")[1].config_src, "cloudflare");
});

test("reports DNS conflict cleanly unless --force-dns is passed and preserves 0600 env files", async () => {
  const conflict = await ensureTunnelDnsRecord(
    {
      listDnsRecords: async () => [
        {
          content: "old.example.com",
          id: "rec-1",
          name: "app.meltiply.com",
          proxied: true,
          type: "CNAME",
        },
      ],
    },
    { hostname: "app.meltiply.com", tunnelId: "tun-1", zoneId: "zone-1" },
  );
  assert.equal(conflict.action, "conflict");

  const updated = updateDotEnvContent("# header\nAPP_URL=https://old\nSECRET=keep\n", {
    APP_URL: "https://dev.meltiply.com",
    CLOUDFLARED_TUNNEL_TOKEN: "tok",
  });
  assert.equal(
    updated,
    "# header\nAPP_URL=https://dev.meltiply.com\nSECRET=keep\nCLOUDFLARED_TUNNEL_TOKEN=tok\n",
  );

  const dir = await mkdtemp(join(tmpdir(), "meltiply-cf-setup-"));
  try {
    const file = join(dir, ".env.selfhost");
    await writeEnvValues(file, { APP_URL: "https://dev.meltiply.com" });
    const mode = (await stat(file)).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(await readFile(file, "utf8"), "APP_URL=https://dev.meltiply.com\n");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
  assert.match(
    CLOUDFLARE_MINIMAL_TOKEN_URL,
    /^https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/api-tokens&permissionGroupKeys=/,
  );
  assert.match(CLOUDFLARE_MINIMAL_TOKEN_URL, /zone_settings/);
  assert.match(CLOUDFLARE_MINIMAL_TOKEN_URL, /zone_waf/);
});

test("handles local-managed tunnel cleanly without calling updateTunnelConfig", async () => {
  const result = await ensureTunnel(
    {
      getTunnel: async () => ({ config_src: "local", id: "tun-local", name: "meltiply-dev" }),
      getTunnelToken: async () => "local-tok",
      updateTunnelConfig: async () => {
        throw new Error("should not update remote config for local tunnel");
      },
    },
    { accountId: "acc-1", existingTunnelId: "tun-local", hostname: "dev.meltiply.com" },
  );
  assert.equal(result.action, "reused");
  assert.equal(result.ingressAction, "local_managed");
  assert.equal(result.token, "local-tok");
});

test("creates reusable allow+deny root protection and hardens TLS/auth rate limit", async () => {
  const createdPolicies = [];
  let createdApp;
  const root = await ensureRootEmailProtection(
    {
      listReusablePolicies: async () => [],
      createReusablePolicy: async (_acc, payload) => {
        const policy = { id: `pol-${createdPolicies.length + 1}`, ...payload };
        createdPolicies.push(policy);
        return policy;
      },
      listAccessApps: async () => [],
      createAccessApp: async (_acc, payload) => {
        createdApp = { id: "app-root", ...payload };
        return createdApp;
      },
    },
    {
      accountId: "acc-1",
      email: "owner@example.com, team@example.com",
      hostname: "app.example.com",
    },
  );
  assert.equal(root.action, "created");
  assert.deepEqual(createdPolicies[0].include, [
    { email: { email: "owner@example.com" } },
    { email: { email: "team@example.com" } },
  ]);
  assert.equal(createdPolicies[1].decision, "deny");
  assert.deepEqual(createdApp.policies, [
    { id: "pol-1", precedence: 1 },
    { id: "pol-2", precedence: 2 },
  ]);

  const settingsCalls = [];
  let putRulesetPayload;
  const hardened = await ensureZoneHardening(
    {
      updateZoneSetting: async (_zone, setting, value) => {
        settingsCalls.push([setting, value]);
      },
      getRateLimitRuleset: async () => ({ rules: [] }),
      putRateLimitRuleset: async (_zone, payload) => {
        putRulesetPayload = payload;
      },
    },
    { hostname: "app.example.com", zoneId: "zone-1" },
  );
  assert.deepEqual(settingsCalls, [
    ["always_use_https", "on"],
    ["min_tls_version", "1.2"],
    ["automatic_https_rewrites", "on"],
  ]);
  assert.equal(hardened.rateLimitAction, "created");
  assert.match(putRulesetPayload.rules[0].expression, /\/api\/auth\//);
});
