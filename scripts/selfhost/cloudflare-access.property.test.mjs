import assert from "node:assert/strict";
import { test } from "node:test";

import fc from "fast-check";

import { probeMediaBypass } from "./cloudflare-access.mjs";

const APP_URL = "https://dev.meltiply.com";
const PROBE_URL = new URL("/api/v1/provider-media/test", APP_URL).href;

function oracleBlocked(location, status) {
  if (status !== 302 || !location) return false;
  try {
    const hostname = new URL(location, PROBE_URL).hostname.replace(/\.$/, "");
    return hostname === "cloudflareaccess.com" || hostname.endsWith(".cloudflareaccess.com");
  } catch {
    return false;
  }
}

const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);
const accessHost = fc.oneof(
  fc.constant("cloudflareaccess.com"),
  fc.constant("team.cloudflareaccess.com."),
  fc.constant("CLOUDFLAREACCESS.COM"),
  label.map((sub) => `${sub}.cloudflareaccess.com`),
  label.map((sub) => `${sub}.CLOUDFLAREACCESS.COM`),
  fc.tuple(label, label).map(([left, right]) => `${left}.${right}.cloudflareaccess.com`),
);
const lookalikeHost = fc.oneof(
  fc.tuple(label, label).map(([left, right]) => `cloudflareaccess.com.${left}.${right}`),
  label.map((prefix) => `${prefix}cloudflareaccess.com`),
  label.map((suffix) => `cloudflareaccess.com-${suffix}`),
  fc.constant("cloudflareaccess.comm"),
  fc.constant("cloudflareaccess.com.evil.example"),
);
const loginPath = "/cdn-cgi/access/login/dev.meltiply.com";
const locationArbitrary = fc.oneof(
  accessHost.map((host) => `https://${host}${loginPath}`),
  accessHost.map((host) => `https://user@${host}${loginPath}`),
  accessHost.map((host) => `//${host}${loginPath}`),
  lookalikeHost.map((host) => `https://${host}${loginPath}`),
  lookalikeHost.map((host) => `//${host}${loginPath}`),
  lookalikeHost.map((host) => `https://cloudflareaccess.com@${host}${loginPath}`),
  accessHost.map((host) => `https://dev.meltiply.com${loginPath}?next=${host}`),
  accessHost.map((host) => `https://dev.meltiply.com/${host}`),
  fc.constantFrom(
    "",
    "not a url",
    "https://",
    "://missing-scheme",
    "/cdn-cgi/access/login/cloudflareaccess.com",
    "/login?next=cloudflareaccess.com",
  ),
);
const statusArbitrary = fc.oneof(
  fc.constant(302),
  fc.constant(302),
  fc.integer({ min: 200, max: 599 }),
);

test("probeMediaBypass blocks only true Cloudflare Access hosts on 302", async () => {
  await fc.assert(
    fc.asyncProperty(locationArbitrary, statusArbitrary, async (location, status) => {
      const result = await probeMediaBypass(APP_URL, async () => ({
        headers: new Headers(location ? { location } : {}),
        status,
      }));
      const blocked = oracleBlocked(location, status);
      assert.equal(result.blockedByAccess, blocked, `location=${location} status=${status}`);
      assert.equal(result.location, blocked ? location : undefined);
      assert.equal(result.ok, !blocked && status === 403);
      assert.equal(result.status, status);
    }),
    { numRuns: 300, seed: 20261209 },
  );
});
