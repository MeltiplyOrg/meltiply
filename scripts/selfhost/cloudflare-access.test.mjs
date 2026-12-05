import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  appCoversBypassPath,
  decodeTunnelAccountId,
  ensureMediaBypassApp,
  findMatchingApps,
  matchesHost,
  parseDotEnv,
  probeMediaBypass,
} from "./cloudflare-access.mjs";

test("decodes account ID from base64 tunnel token or cloudflared command", () => {
  const payload = Buffer.from(
    JSON.stringify({ a: "6553d58b06a5f8d493c6860c59e66fe5", t: "tunnel-id", s: "secret" }),
  ).toString("base64");
  assert.equal(decodeTunnelAccountId(payload), "6553d58b06a5f8d493c6860c59e66fe5");
  assert.equal(
    decodeTunnelAccountId(`cloudflared tunnel run --token ${payload}`),
    "6553d58b06a5f8d493c6860c59e66fe5",
  );
  assert.equal(decodeTunnelAccountId("not-base64"), undefined);
});

test("matches exact, wildcard, and subpath Access app domains against hostname", () => {
  assert.equal(matchesHost("dev.meltiply.com", "dev.meltiply.com"), true);
  assert.equal(matchesHost("dev.meltiply.com/api/v1/provider-media/*", "dev.meltiply.com"), true);
  assert.equal(matchesHost("*.meltiply.com", "dev.meltiply.com"), true);
  assert.equal(matchesHost("other.meltiply.com", "dev.meltiply.com"), false);

  const apps = [
    { id: "1", type: "self_hosted", domain: "*.meltiply.com" },
    { id: "2", type: "self_hosted", domain: "docs.meltiply.com" },
    {
      id: "3",
      type: "self_hosted",
      self_hosted_domains: ["dev.meltiply.com/api/v1/provider-media/*"],
    },
  ];
  assert.deepEqual(
    findMatchingApps(apps, "dev.meltiply.com").map((app) => app.id),
    ["1", "3"],
  );
  assert.equal(appCoversBypassPath(apps[2], "dev.meltiply.com/api/v1/provider-media/*"), true);
  assert.equal(appCoversBypassPath(apps[0], "dev.meltiply.com/api/v1/provider-media/*"), false);
});

test("parses dotenv values cleanly", () => {
  assert.deepEqual(
    parseDotEnv('# comment\nAPP_URL="https://dev.meltiply.com"\nCLOUDFLARE_API_TOKEN=tok-123\n'),
    { APP_URL: "https://dev.meltiply.com", CLOUDFLARE_API_TOKEN: "tok-123" },
  );
});

test("creates reusable bypass policy and self-hosted /api/v1/provider-media/* app when missing", async () => {
  const calls = [];
  const fakeClient = {
    listReusablePolicies: async () => [],
    createReusablePolicy: async (_accountId, payload) => {
      calls.push(["createPolicy", payload]);
      return { id: "pol-1", ...payload };
    },
    listAccessApps: async () => [
      { id: "app-root", name: "Dev Site", type: "self_hosted", domain: "dev.meltiply.com" },
    ],
    createAccessApp: async (_accountId, payload) => {
      calls.push(["createApp", payload]);
      return { id: "app-media", ...payload };
    },
    updateAccessApp: async () => {
      throw new Error("should not update when creating");
    },
  };

  const result = await ensureMediaBypassApp(fakeClient, {
    accountId: "6553d58b06a5f8d493c6860c59e66fe5",
    hostname: "dev.meltiply.com",
  });
  assert.equal(result.action, "created");
  assert.equal(result.policyCreated, true);
  assert.equal(result.bypassDomain, "dev.meltiply.com/api/v1/provider-media/*");
  assert.equal(result.matchingApps.length, 1);
  assert.deepEqual(calls[0][1], {
    decision: "bypass",
    include: [{ everyone: {} }],
    name: "Meltiply Bypass Everyone",
  });
  assert.deepEqual(calls[1][1].policies, [{ id: "pol-1", precedence: 1 }]);
  assert.equal(calls[1][1].domain, "dev.meltiply.com/api/v1/provider-media/*");
});

test("reuses existing bypass policy and skips update when /api/v1/provider-media/* app already matches", async () => {
  const fakeClient = {
    listReusablePolicies: async () => [
      { id: "pol-existing", name: "Bypass All", decision: "bypass", include: [{ everyone: {} }] },
    ],
    createReusablePolicy: async () => {
      throw new Error("should reuse policy");
    },
    listAccessApps: async () => [
      {
        id: "app-media",
        name: "Media Bypass",
        type: "self_hosted",
        domain: "dev.meltiply.com/api/v1/provider-media/*",
        policies: [{ id: "pol-existing", precedence: 1 }],
      },
    ],
    createAccessApp: async () => {
      throw new Error("should not recreate app");
    },
    updateAccessApp: async () => {
      throw new Error("should not update already configured app");
    },
  };

  const result = await ensureMediaBypassApp(fakeClient, {
    accountId: "6553d58b06a5f8d493c6860c59e66fe5",
    hostname: "dev.meltiply.com",
  });
  assert.equal(result.action, "unchanged");
  assert.equal(result.policyCreated, false);
});

test("probes /api/v1/provider-media/test to distinguish Access login redirect from Meltiply 403", async () => {
  const redirected = await probeMediaBypass("https://dev.meltiply.com", async () => ({
    status: 302,
    headers: new Headers({
      location:
        "https://meltiply-docs-pages.cloudflareaccess.com/cdn-cgi/access/login/dev.meltiply.com",
    }),
  }));
  assert.equal(redirected.blockedByAccess, true);
  assert.equal(redirected.ok, false);

  for (const location of [
    "https://dev.meltiply.com/cdn-cgi/access/login?next=cloudflareaccess.com",
    "https://notcloudflareaccess.com/cdn-cgi/access/login",
    "https://cloudflareaccess.com.evil.example/cdn-cgi/access/login",
    "/cdn-cgi/access/login/cloudflareaccess.com",
  ]) {
    const spoofed = await probeMediaBypass("https://dev.meltiply.com", async () => ({
      status: 302,
      headers: new Headers({ location }),
    }));
    assert.equal(spoofed.blockedByAccess, false, location);
  }

  const bypassed = await probeMediaBypass("https://dev.meltiply.com", async () => ({
    status: 403,
    headers: new Headers(),
  }));
  assert.equal(bypassed.blockedByAccess, false);
  assert.equal(bypassed.ok, true);
  assert.match(
    CLOUDFLARE_TOKEN_TEMPLATE_URL,
    /^https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/api-tokens&permissionGroupKeys=/,
  );
});
