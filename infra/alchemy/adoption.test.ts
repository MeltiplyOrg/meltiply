import { readFileSync } from "node:fs";

import { expect, test } from "bun:test";

import { apiWorkerName } from "./api-worker";
import { automationWorkerName, mediaProcessorName, replyWorkflowName } from "./automation-worker";
import { frontendAppProps, publicSiteProps } from "./frontends";
import { hyperdriveName } from "./hyperdrive";
import { dlqName, queueName, workloadNames, workloadSettings } from "./queues";
import { parseStageName } from "./stages";
import { oauthStateClassName, stateWorkerName } from "./state-worker";
import {
  assetsBucketName,
  assetsCorsRules,
  assetsLifecycleRules,
  defaultStorageConfig,
} from "./storage";

// Adoption identity contract: every physical name and Durable Object class
// below is the name the Terraform/Wrangler-owned staging (and production)
// installation already uses. Alchemy adoption finds live resources by these
// identities, so a rename here turns an in-place adoption into a
// replacement. Keep this table in lockstep with infra/cloudflare and the
// Wrangler configs; docs/alchemy-adoption.md inventories the same mapping.

const staging = parseStageName("staging");
const production = parseStageName("production");

test("staging adoption names match the Terraform-owned physical names", () => {
  expect(assetsBucketName(staging)).toBe("meltiply-assets-staging");
  expect(hyperdriveName("authenticated", staging)).toBe("meltiply-authenticated-staging");
  expect(hyperdriveName("system", staging)).toBe("meltiply-system-staging");
  expect(apiWorkerName(staging)).toBe("meltiply-api");
  expect(automationWorkerName(staging)).toBe("meltiply-automation");
  expect(stateWorkerName(staging)).toBe("meltiply-state");
  expect(mediaProcessorName(staging)).toBe("meltiply-media-processor");
  expect(replyWorkflowName(staging)).toBe("meltiply-reply-staging");
  expect(frontendAppProps(staging, {}, { version: "test" }).name).toBe("meltiply-frontend-staging");
  // The public site has no Terraform predecessor; adoption creates it.
  expect(publicSiteProps(staging, {}).name).toBe("meltiply-public-staging");
});

test("production adoption names match the Terraform-owned physical names", () => {
  expect(assetsBucketName(production)).toBe("meltiply-assets-production");
  expect(hyperdriveName("authenticated", production)).toBe("meltiply-authenticated-production");
  expect(hyperdriveName("system", production)).toBe("meltiply-system-production");
  expect(apiWorkerName(production)).toBe("meltiply-api-production");
  expect(automationWorkerName(production)).toBe("meltiply-automation-production");
  expect(stateWorkerName(production)).toBe("meltiply-state-production");
  expect(mediaProcessorName(production)).toBe("meltiply-media-processor-production");
  expect(replyWorkflowName(production)).toBe("meltiply-reply-production");
  expect(frontendAppProps(production, {}, { version: "test" }).name).toBe(
    "meltiply-frontend-production",
  );
  expect(publicSiteProps(production, {}).name).toBe("meltiply-public");
});

test("queue and DLQ names cover the twelve Terraform workloads in both stages", () => {
  expect(workloadNames).toHaveLength(12);
  for (const workload of workloadNames) {
    expect(queueName(workload, staging)).toBe(`meltiply-${workload}-staging`);
    expect(dlqName(workload, staging)).toBe(`meltiply-${workload}-staging-dlq`);
    expect(queueName(workload, production)).toBe(`meltiply-${workload}-production`);
    expect(dlqName(workload, production)).toBe(`meltiply-${workload}-production-dlq`);
  }
});

test("workload consumer settings match the Terraform workload table", () => {
  const expected = {
    analytics: [10, 3, 3, 120000],
    "asset-processing": [5, 4, 3, 30000],
    "channel-revocation": [10, 3, 3, 30000],
    comments: [10, 3, 3, 120000],
    notifications: [10, 2, 5, 30000],
    "publish-facebook": [5, 1, 5, 300000],
    "publish-instagram": [5, 1, 5, 300000],
    "publish-threads": [5, 1, 5, 300000],
    "publish-tiktok": [5, 1, 5, 300000],
    "publish-youtube": [5, 1, 5, 300000],
    replies: [10, 3, 3, 30000],
    "token-refresh": [10, 2, 3, 120000],
  } as const satisfies Record<
    (typeof workloadNames)[number],
    readonly [number, number, number, number]
  >;
  for (const workload of workloadNames) {
    const settings = workloadSettings(workload);
    expect(
      [
        settings.batchSize,
        settings.maxConcurrency,
        settings.maxRetries,
        settings.visibilityTimeoutMs,
      ],
      workload,
    ).toEqual([...expected[workload]]);
    expect(settings.maxWaitTimeMs).toBe(5000);
    expect(settings.retryDelay).toBe(5);
  }
});

test("bucket CORS and lifecycle rule ids match the Terraform storage module", () => {
  const [cors] = assetsCorsRules(defaultStorageConfig);
  expect(cors?.id).toBe("direct-browser-upload");
  expect(assetsLifecycleRules(defaultStorageConfig).map((rule) => rule.id)).toEqual([
    "abort-incomplete-multipart",
    "expire-staging-objects",
  ]);
});

test("Durable Object classes match the live Wrangler migration history", () => {
  const stateWrangler = readFileSync(
    new URL("../../workers/state/wrangler.jsonc", import.meta.url),
    "utf8",
  );
  expect(stateWrangler).toContain(`"new_sqlite_classes": ["${oauthStateClassName}"]`);
  expect(oauthStateClassName).toBe("OAuthStateCoordinator");

  const automationWrangler = readFileSync(
    new URL("../../workers/automation/wrangler.jsonc", import.meta.url),
    "utf8",
  );
  expect(automationWrangler).toContain('"new_sqlite_classes": ["MediaProcessorContainer"]');
  expect(automationWrangler).toContain('"name": "meltiply-reply-staging"');
});
