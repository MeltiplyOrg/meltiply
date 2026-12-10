import { expect, test } from "bun:test";

import { meltiplyStackConfigFromEnv } from "./release-config";

test("release environment controls rollout, queue transition, domains, and zone ownership inputs", () => {
  const config = meltiplyStackConfigFromEnv({
    MELTIPLY_API_ROLLOUT_PERCENTAGE: "25",
    MELTIPLY_QUEUE_DELIVERY_PAUSED: "false",
    MELTIPLY_ATTACH_QUEUE_CONSUMERS: "true",
    MELTIPLY_ATTACH_CUSTOM_DOMAINS: "true",
    CLOUDFLARE_ZONE_ID: "0".repeat(32),
  });
  expect(config.api.rolloutTraffic).toBe(25);
  expect(config.queues).toMatchObject({ deliveryPaused: false, attachConsumers: true });
  expect(config.edge).toMatchObject({
    attachCustomDomains: true,
    zoneId: "0".repeat(32),
  });
});

test("release environment captures storage and zone-security values for the install", () => {
  const config = meltiplyStackConfigFromEnv({
    MELTIPLY_ALLOWED_ORIGINS: "https://example.com, https://app.example.com",
    MELTIPLY_APP_URL: "https://staging.meltiply.com",
    MELTIPLY_PROTECTED_APP_HOSTNAMES: "staging=staging.meltiply.com,production=meltiply.com",
    MELTIPLY_R2_JURISDICTION: "eu",
    MELTIPLY_R2_LOCATION_HINT: "weur",
    MELTIPLY_RATE_LIMIT_REQUESTS_PER_MINUTE: "240",
    MELTIPLY_OPERATOR_ACCESS_TAGS: "environment:staging,service:operator",
  });
  expect(config.storage).toMatchObject({
    allowedOrigins: ["https://example.com", "https://app.example.com"],
    appUrl: "https://staging.meltiply.com",
    jurisdiction: "eu",
    locationHint: "weur",
  });
  expect(config.edge).toMatchObject({
    protectedAppHostnames: { production: "meltiply.com", staging: "staging.meltiply.com" },
    rateLimitRequestsPerMinute: 240,
    operatorAccess: { tags: ["environment:staging", "service:operator"] },
  });
});

test("release environment rejects malformed install values", () => {
  expect(() => meltiplyStackConfigFromEnv({ MELTIPLY_R2_JURISDICTION: "moon" })).toThrow(
    "MELTIPLY_R2_JURISDICTION",
  );
  expect(() => meltiplyStackConfigFromEnv({ MELTIPLY_R2_LOCATION_HINT: "moon" })).toThrow(
    "MELTIPLY_R2_LOCATION_HINT",
  );
  expect(() => meltiplyStackConfigFromEnv({ MELTIPLY_PROTECTED_APP_HOSTNAMES: "staging" })).toThrow(
    "MELTIPLY_PROTECTED_APP_HOSTNAMES",
  );
  expect(() =>
    meltiplyStackConfigFromEnv({
      MELTIPLY_PROTECTED_APP_HOSTNAMES: "staging=a.com,staging=b.com",
    }),
  ).toThrow("MELTIPLY_PROTECTED_APP_HOSTNAMES");
  expect(() =>
    meltiplyStackConfigFromEnv({ MELTIPLY_RATE_LIMIT_REQUESTS_PER_MINUTE: "0" }),
  ).toThrow("MELTIPLY_RATE_LIMIT_REQUESTS_PER_MINUTE");
});

test("release environment carries the deployment mode and rejects malformed values", () => {
  expect(meltiplyStackConfigFromEnv({}).api.deploymentMode).toBe("selfhost");
  expect(
    meltiplyStackConfigFromEnv({ MELTIPLY_DEPLOYMENT_MODE: "cloud" }).api.deploymentMode,
  ).toBe("cloud");
  expect(() => meltiplyStackConfigFromEnv({ MELTIPLY_DEPLOYMENT_MODE: "saas" })).toThrow(
    "MELTIPLY_DEPLOYMENT_MODE must be selfhost or cloud",
  );
});

test("release environment defaults inherit the stack and rejects malformed values", () => {
  const defaults = meltiplyStackConfigFromEnv({});
  expect(defaults.api.rolloutTraffic).toBeUndefined();
  expect(defaults.edge.attachCustomDomains).toBe(false);
  expect(() => meltiplyStackConfigFromEnv({ MELTIPLY_API_ROLLOUT_PERCENTAGE: "12.5" })).toThrow(
    "MELTIPLY_API_ROLLOUT_PERCENTAGE",
  );
  expect(() => meltiplyStackConfigFromEnv({ MELTIPLY_QUEUE_DELIVERY_PAUSED: "yes" })).toThrow(
    "true or false",
  );
});
