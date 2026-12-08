import { expect, test } from "bun:test";

import {
  assertWorkloadVisibility,
  defaultAutomationWorkerName,
  dlqName,
  queueName,
  workloadNames,
  workloadSettings,
  type WorkloadName,
  type WorkloadSettings,
} from "./queues";
import { parseStageName } from "./stages";

const expected: Record<WorkloadName, WorkloadSettings> = {
  analytics: {
    batchSize: 10,
    maxConcurrency: 3,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 120000,
  },
  "asset-processing": {
    batchSize: 5,
    maxConcurrency: 4,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 30000,
  },
  "channel-revocation": {
    batchSize: 10,
    maxConcurrency: 3,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 30000,
  },
  comments: {
    batchSize: 10,
    maxConcurrency: 3,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 120000,
  },
  notifications: {
    batchSize: 10,
    maxConcurrency: 2,
    maxRetries: 5,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 30000,
  },
  "publish-facebook": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-instagram": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-threads": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-tiktok": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-youtube": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 300000,
  },
  replies: {
    batchSize: 10,
    maxConcurrency: 3,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 30000,
  },
  "token-refresh": {
    batchSize: 10,
    maxConcurrency: 2,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 120000,
  },
};

test("all twelve workload consumer settings match the Terraform table exactly", () => {
  expect(workloadNames).toEqual([
    "analytics",
    "asset-processing",
    "channel-revocation",
    "comments",
    "notifications",
    "publish-facebook",
    "publish-instagram",
    "publish-threads",
    "publish-tiktok",
    "publish-youtube",
    "replies",
    "token-refresh",
  ]);
  expect(Object.fromEntries(workloadNames.map((name) => [name, workloadSettings(name)]))).toEqual(
    expected,
  );
});

test("queue, DLQ, and automation worker names match Terraform conventions", () => {
  for (const stageName of ["staging", "production", "dev_openbot", "pr-218"]) {
    const stage = parseStageName(stageName);
    expect(queueName("analytics", stage)).toBe(`meltiply-analytics-${stageName}`);
    expect(dlqName("analytics", stage)).toBe(`meltiply-analytics-${stageName}-dlq`);
  }
  expect(defaultAutomationWorkerName(parseStageName("staging"))).toBe("meltiply-automation");
  expect(defaultAutomationWorkerName(parseStageName("production"))).toBe(
    "meltiply-automation-production",
  );
  expect(defaultAutomationWorkerName(parseStageName("dev_openbot"))).toBe(
    "meltiply-automation-dev_openbot",
  );
});

test("provider-attempt lease guard rejects unsafe visibility only for provider sync workloads", () => {
  for (const workload of ["analytics", "comments", "token-refresh"] as const) {
    expect(() =>
      assertWorkloadVisibility(workload, { ...expected[workload], visibilityTimeoutMs: 60000 }),
    ).toThrowError(/greater than 60000/);
  }
  expect(() =>
    assertWorkloadVisibility("replies", { ...expected.replies, visibilityTimeoutMs: 30000 }),
  ).not.toThrow();
});
