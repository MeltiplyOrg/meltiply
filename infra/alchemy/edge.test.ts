import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";

import {
  defaultEdgeConfig,
  hostnameFromAppUrl,
  managesZoneSecurity,
  operatorAccessResources,
  operatorAccessSettings,
  protectedAppHostnames,
  protectedHostExpression,
  rateLimitExpression,
  rateLimitRequestsPerMinute,
  zoneSecurityResources,
  type EdgeConfig,
} from "./edge";
import { parseStageName } from "./stages";

process.env.CLOUDFLARE_API_TOKEN ??= "edge-test-token";
process.env.CLOUDFLARE_ACCOUNT_ID ??= "00000000000000000000000000000000";
import { cloudflareStandIn } from "./cloudflare-stand-in";
import { meltiplyProviders } from "./stack";
import { planForTest, propsOf } from "./test-support/plan-test";

const stageName = "dev_openbot";
const harness = Test.make({
  providers: meltiplyProviders,
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: stageName,
});

const zoneId = "00000000000000000000000000000000";

const standIn = cloudflareStandIn();
const realFetch = globalThis.fetch;
beforeAll(() => {
  spyOn(globalThis, "fetch").mockImplementation(standIn.fetch);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

const staging = parseStageName("staging");
const production = parseStageName("production");

const securityConfig = {
  ...defaultEdgeConfig,
  zoneId,
  protectedAppHostnames: {
    staging: "staging.meltiply.com",
    production: "app.meltiply.com",
  },
  managedWafRulesetId: "efb7b8c9492944658a3d0f3c8f4a5e6d",
  rateLimitRequestsPerMinute: 240,
} satisfies EdgeConfig;

test("edge helpers match the established host, rate-limit, and ownership expressions", () => {
  expect(hostnameFromAppUrl("https://staging.meltiply.com")).toBe("staging.meltiply.com");
  expect(() => hostnameFromAppUrl("https://staging.meltiply.com/path")).toThrow(
    "without credentials",
  );
  expect(managesZoneSecurity(staging, {})).toBe(true);
  expect(managesZoneSecurity(production, {})).toBe(false);
  expect(managesZoneSecurity(production, { manageZoneSecurity: true })).toBe(true);

  const hostnames = {
    production: "app.meltiply.com",
    staging: "staging.meltiply.com",
  };
  expect(protectedHostExpression({ staging: "staging.meltiply.com" })).toBe(
    'http.host eq "staging.meltiply.com"',
  );
  expect(protectedHostExpression(hostnames)).toBe(
    'http.host in {"app.meltiply.com" "staging.meltiply.com"}',
  );
  expect(rateLimitExpression(hostnames)).toBe(
    '(http.host in {"app.meltiply.com" "staging.meltiply.com"} and starts_with(http.request.uri.path, "/api/"))',
  );
  expect(rateLimitRequestsPerMinute({ rateLimitRequestsPerMinute: 240 })).toBe(240);
  expect(() => rateLimitRequestsPerMinute({ rateLimitRequestsPerMinute: 0 })).toThrow(
    "positive integer",
  );
  expect(() => rateLimitRequestsPerMinute({ rateLimitRequestsPerMinute: 1.5 })).toThrow(
    "positive integer",
  );
});

test("zone security coverage validates exact stage coverage", () => {
  expect(protectedAppHostnames(production, "app.meltiply.com", securityConfig)).toEqual(
    securityConfig.protectedAppHostnames,
  );
  expect(() => protectedAppHostnames(production, "other.meltiply.com", securityConfig)).toThrow(
    "exact app hostname",
  );
  expect(() =>
    protectedAppHostnames(staging, "staging.meltiply.com", {
      protectedAppHostnames: { staging: "bad_hostname" },
    }),
  ).toThrow("bare lowercase DNS hostnames");
});

test("operator Access settings reject empty and wildcard email domains", () => {
  expect(operatorAccessSettings(undefined)).toBeUndefined();
  expect(
    operatorAccessSettings({
      enabled: true,
      hostname: "ops.meltiply.com",
      emailDomains: ["example.com", "team.example.com", "example.com"],
    }),
  ).toEqual({ emailDomains: ["example.com", "team.example.com"], hostname: "ops.meltiply.com" });
  for (const emailDomains of [[], ["*"], ["*.example.com"], [""], ["EXAMPLE.COM"]]) {
    expect(() =>
      operatorAccessSettings({
        enabled: true,
        hostname: "ops.meltiply.com",
        emailDomains,
      }),
    ).toThrow("non-wildcard email domains");
  }
});

harness.test.provider(
  "operator Access plan matches the established application and email-domain-only policy",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* planForTest(
        stack,
        operatorAccessResources(staging, {
          enabled: true,
          hostname: "ops.staging.meltiply.com",
          emailDomains: ["example.com", "team.example.com"],
          tags: ["environment:staging", "service:operator"],
        }),
      );
      const policy = propsOf(plan.resources["OperatorAccessPolicy"]);
      expect(policy).toMatchObject({
        name: "Meltiply Staging Operations operators",
        decision: "allow",
        include: [
          { emailDomain: { domain: "example.com" } },
          { emailDomain: { domain: "team.example.com" } },
        ],
        sessionDuration: "8h",
      });
      expect(JSON.stringify(policy.include)).not.toContain("everyone");
      const application = propsOf(plan.resources["OperatorAccessApplication"]);
      expect(application).toMatchObject({
        name: "Meltiply Staging Operations",
        domain: "ops.staging.meltiply.com",
        type: "self_hosted",
        sessionDuration: "8h",
        autoRedirectToIdentity: true,
        enableBindingCookie: true,
        httpOnlyCookieAttribute: true,
        optionsPreflightBypass: false,
        sameSiteCookieAttribute: "strict",
        tags: ["environment:staging", "service:operator"],
      });
      expect(application.policies).toHaveLength(1);
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "zone owner declares rate-limit and managed-WAF entrypoint rules with established parity",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* planForTest(
        stack,
        zoneSecurityResources(staging, securityConfig, "staging.meltiply.com"),
      );
      const rateLimit = propsOf(plan.resources["ZoneRateLimitRuleset"]);
      expect(rateLimit).toMatchObject({
        phase: "http_ratelimit",
        name: "Meltiply API rate controls",
        description: "Bound per-IP limit for the protected API surfaces.",
      });
      expect(rateLimit.rules).toEqual([
        {
          action: "block",
          description: "Block sustained API request bursts.",
          enabled: true,
          expression:
            '(http.host in {"app.meltiply.com" "staging.meltiply.com"} and starts_with(http.request.uri.path, "/api/"))',
          ref: "meltiply-api-per-ip",
          ratelimit: {
            characteristics: ["cf.colo.id", "ip.src"],
            mitigationTimeout: 60,
            period: 60,
            requestsPerPeriod: 240,
            requestsToOrigin: true,
          },
        },
      ]);
      const waf = propsOf(plan.resources["ZoneManagedWafRuleset"]);
      expect(waf).toMatchObject({
        phase: "http_request_firewall_managed",
        name: "Meltiply managed WAF",
        description: "Cloudflare managed protections for the protected apps.",
      });
      expect(waf.rules).toEqual([
        {
          action: "execute",
          description: "Execute the approved Cloudflare managed ruleset.",
          enabled: true,
          expression: 'http.host in {"app.meltiply.com" "staging.meltiply.com"}',
          ref: "meltiply-managed-waf",
          actionParameters: { id: "efb7b8c9492944658a3d0f3c8f4a5e6d" },
        },
      ]);
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "non-owning stages do not claim zone-shared security entrypoints",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* planForTest(
        stack,
        zoneSecurityResources(production, securityConfig, "app.meltiply.com"),
      );
      expect(plan.resources["ZoneRateLimitRuleset"]).toBeUndefined();
      expect(plan.resources["ZoneManagedWafRuleset"]).toBeUndefined();
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "managed WAF remains absent without an approved managed ruleset id",
  (stack) =>
    Effect.gen(function* () {
      const { managedWafRulesetId: _managedWafRulesetId, ...withoutWaf } = securityConfig;
      const plan = yield* planForTest(
        stack,
        zoneSecurityResources(staging, withoutWaf, "staging.meltiply.com"),
      );
      expect(plan.resources["ZoneRateLimitRuleset"]).toBeDefined();
      expect(plan.resources["ZoneManagedWafRuleset"]).toBeUndefined();
    }),
  { timeout: 30_000 },
);
