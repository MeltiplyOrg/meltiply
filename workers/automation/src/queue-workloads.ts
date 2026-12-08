import type { Platform } from "@meltiply/domain";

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

export const workloadQueueName = (workload: WorkloadName, environment: string) =>
  `meltiply-${workload}-${environment}`;

export const workloadLogicalId = (workload: string, suffix: string) =>
  `${workload
    .split("-")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join("")}${suffix}`;

export type PublishPlatform = Platform;
export type PublishWorkloadName = Extract<
  WorkloadName,
  | "publish-facebook"
  | "publish-instagram"
  | "publish-threads"
  | "publish-tiktok"
  | "publish-youtube"
>;

export const publishWorkloadFor = (platform: PublishPlatform): PublishWorkloadName =>
  `publish-${platform}`;

export const workloadBindingNames = {
  analytics: "ANALYTICS_QUEUE",
  "asset-processing": "ASSET_PROCESSING_QUEUE",
  "channel-revocation": "CHANNEL_REVOCATION_QUEUE",
  comments: "COMMENTS_QUEUE",
  notifications: "NOTIFICATIONS_QUEUE",
  "publish-facebook": "FACEBOOK_PUBLISH_QUEUE",
  "publish-instagram": "INSTAGRAM_PUBLISH_QUEUE",
  "publish-threads": "THREADS_PUBLISH_QUEUE",
  "publish-tiktok": "TIKTOK_PUBLISH_QUEUE",
  "publish-youtube": "YOUTUBE_PUBLISH_QUEUE",
  replies: "REPLIES_QUEUE",
  "token-refresh": "TOKEN_REFRESH_QUEUE",
} as const satisfies Record<WorkloadName, string>;
