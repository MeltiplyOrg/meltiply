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
