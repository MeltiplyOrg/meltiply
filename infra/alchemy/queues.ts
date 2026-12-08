import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import type { Input } from "alchemy/Input";
import * as RemovalPolicy from "alchemy/RemovalPolicy";

import { QueueConsumer } from "./queue-consumer";
import type { ParsedStage } from "./stages";

export type WorkloadSettings = {
  readonly batchSize: number;
  readonly maxConcurrency: number;
  readonly maxRetries: number;
  readonly maxWaitTimeMs: number;
  readonly retryDelay: number;
  readonly visibilityTimeoutMs: number;
};

const defaults = {
  maxWaitTimeMs: 5000,
  retryDelay: 5,
  visibilityTimeoutMs: 30000,
} as const;

const workloads = {
  analytics: { batchSize: 10, maxConcurrency: 3, maxRetries: 3, visibilityTimeoutMs: 120000 },
  "asset-processing": { batchSize: 5, maxConcurrency: 4, maxRetries: 3 },
  "channel-revocation": { batchSize: 10, maxConcurrency: 3, maxRetries: 3 },
  comments: { batchSize: 10, maxConcurrency: 3, maxRetries: 3, visibilityTimeoutMs: 120000 },
  notifications: { batchSize: 10, maxConcurrency: 2, maxRetries: 5 },
  "publish-facebook": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-instagram": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-threads": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    visibilityTimeoutMs: 300000,
  },
  "publish-tiktok": { batchSize: 5, maxConcurrency: 1, maxRetries: 5, visibilityTimeoutMs: 300000 },
  "publish-youtube": {
    batchSize: 5,
    maxConcurrency: 1,
    maxRetries: 5,
    visibilityTimeoutMs: 300000,
  },
  replies: { batchSize: 10, maxConcurrency: 3, maxRetries: 3 },
  "token-refresh": { batchSize: 10, maxConcurrency: 2, maxRetries: 3, visibilityTimeoutMs: 120000 },
} as const;

export type WorkloadName = keyof typeof workloads;
export const workloadNames: readonly WorkloadName[] = [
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
];

export const workloadSettings = (name: WorkloadName): WorkloadSettings => ({
  ...defaults,
  ...workloads[name],
});

export const queueName = (workload: string, stage: ParsedStage) =>
  `meltiply-${workload}-${stage.stage}`;
export const dlqName = (workload: string, stage: ParsedStage) =>
  `${queueName(workload, stage)}-dlq`;
const requiresLongVisibility = (name: string) =>
  name === "analytics" || name === "comments" || name === "token-refresh";

export function assertWorkloadVisibility(name: string, settings: WorkloadSettings) {
  if (requiresLongVisibility(name) && settings.visibilityTimeoutMs <= 60000) {
    throw new TypeError(`${name} visibilityTimeoutMs must be greater than 60000`);
  }
}

function assertValidWorkloadSettings(name: string, settings: WorkloadSettings) {
  const ranges: Array<[number, number, number, string]> = [
    [settings.batchSize, 1, 100, "batchSize"],
    [settings.maxConcurrency, 1, 20, "maxConcurrency"],
    [settings.maxRetries, 1, 100, "maxRetries"],
    [settings.maxWaitTimeMs, 0, 60000, "maxWaitTimeMs"],
    [settings.retryDelay, 0, 43200, "retryDelay"],
    [settings.visibilityTimeoutMs, 1000, 43200000, "visibilityTimeoutMs"],
  ];
  for (const [value, minimum, maximum, label] of ranges) {
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw new TypeError(`${name} ${label} must be an integer from ${minimum} to ${maximum}`);
    }
  }
  assertWorkloadVisibility(name, settings);
}

export type QueueTopologyConfig = {
  readonly attachConsumers: boolean;
  readonly deliveryPaused: boolean;
};

export const defaultQueueTopologyConfig = {
  attachConsumers: false,
  deliveryPaused: true,
} satisfies QueueTopologyConfig;

const logicalId = (workload: string, suffix: string) =>
  `${workload
    .split("-")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join("")}${suffix}`;

export const queueResources = (
  stage: ParsedStage,
  config: QueueTopologyConfig = defaultQueueTopologyConfig,
) =>
  Effect.forEach(
    workloadNames,
    (workload) =>
      Effect.gen(function* () {
        const settings = workloadSettings(workload);
        assertValidWorkloadSettings(workload, settings);
        const protectedStage = stage.kind === "staging" || stage.kind === "production";
        const queue = yield* Cloudflare.Queues.Queue(logicalId(workload, "Queue"), {
          name: queueName(workload, stage),
          deliveryDelay: 0,
          deliveryPaused: config.deliveryPaused,
          messageRetentionPeriod: 1209600,
        }).pipe(RemovalPolicy.retain(protectedStage));
        const dlq = yield* Cloudflare.Queues.Queue(logicalId(workload, "Dlq"), {
          name: dlqName(workload, stage),
          deliveryDelay: 0,
          deliveryPaused: false,
          messageRetentionPeriod: 1209600,
        }).pipe(RemovalPolicy.retain(protectedStage));
        const dlqPullConsumer = yield* QueueConsumer(logicalId(workload, "DlqPullConsumer"), {
          queueId: dlq.queueId,
          type: "http_pull",
          settings: { batchSize: 100, retryDelay: 60, visibilityTimeoutMs: 300000 },
        });
        return { workload, settings, queue, dlq, workerConsumer: undefined, dlqPullConsumer };
      }),
    { concurrency: 1 },
  );

export type WorkloadQueueTopology = Effect.Success<ReturnType<typeof queueResources>>[number];

export const attachWorkerConsumers = (
  topology: readonly WorkloadQueueTopology[],
  scriptName: Input<string>,
) =>
  Effect.forEach(
    topology,
    (entry) =>
      Effect.gen(function* () {
        const workerConsumer = yield* QueueConsumer(logicalId(entry.workload, "WorkerConsumer"), {
          queueId: entry.queue.queueId,
          type: "worker",
          scriptName,
          deadLetterQueue: entry.dlq.queueName,
          settings: entry.settings,
        });
        return { ...entry, workerConsumer };
      }),
    { concurrency: 1 },
  );
