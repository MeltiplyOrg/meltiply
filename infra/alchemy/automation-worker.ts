import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Connection } from "@alchemy.run/cloudflare/Hyperdrive/Connection";
import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import { dnsStageSuffix } from "./dns-stage";
import type { WorkloadName, WorkloadQueueTopology } from "./queues";
import type { ParsedStage } from "./stages";
import {
  ephemeralWorkersDev,
  meltiplyWorkerCompatibility,
  meltiplyWorkerObservability,
} from "./worker-defaults";

const automationWorkerEntry = fileURLToPath(
  new URL("../../workers/automation/src/index.ts", import.meta.url),
);
const mediaProcessorContext = fileURLToPath(
  new URL("../../workers/automation/processor", import.meta.url),
);

type ProviderAcceptance = {
  readonly facebook: boolean;
  readonly instagram: boolean;
  readonly instagramEngagement: boolean;
  readonly threads: boolean;
  readonly threadsEngagement: boolean;
  readonly tiktok: boolean;
  readonly youtube: boolean;
};

type ProviderClientIds = {
  readonly facebook?: string;
  readonly instagram?: string;
  readonly threads?: string;
  readonly tiktok?: string;
  readonly youtubeShorts?: string;
};

export type AutomationWorkerConfig = {
  readonly appUrl: string;
  readonly version: string;
  readonly mailFromAddress: string;
  readonly mailFromName: string;
  readonly objectStorageProvider: "r2" | "s3";
  readonly s3?: {
    readonly bucket: string;
    readonly endpoint: string;
    readonly forcePathStyle: boolean;
    readonly region: string;
  };
  readonly reportingPosthogHost?: string;
  readonly reportingPosthogProjectToken?: string;
  readonly tiktokMediaUrlPrefix?: string;
  readonly providerAcceptance: ProviderAcceptance;
  readonly providerClientIds: ProviderClientIds;
  readonly localDevMode?: "worker" | "external";
};

export const defaultAutomationWorkerConfig: AutomationWorkerConfig = {
  appUrl: "https://staging.meltiply.com",
  version: "1.0.0-target.0",
  mailFromAddress: "noreply@staging.meltiply.com",
  mailFromName: "Meltiply",
  objectStorageProvider: "r2",
  providerAcceptance: {
    facebook: false,
    instagram: false,
    instagramEngagement: false,
    threads: false,
    threadsEngagement: false,
    tiktok: false,
    youtube: false,
  },
  providerClientIds: {},
} satisfies AutomationWorkerConfig;

export function automationWorkerName(stage: ParsedStage) {
  if (stage.kind === "staging") return "meltiply-automation";
  if (stage.kind === "production") return "meltiply-automation-production";
  return `meltiply-automation-${dnsStageSuffix(stage)}`;
}

export function mediaProcessorName(stage: ParsedStage) {
  return stage.kind === "staging"
    ? "meltiply-media-processor"
    : `meltiply-media-processor-${dnsStageSuffix(stage)}`;
}

export function replyWorkflowName(stage: ParsedStage) {
  return `meltiply-reply-${dnsStageSuffix(stage)}`;
}

const secretValue = (name: string, fallback: string, dev: boolean) =>
  dev
    ? Config.Redacted(name).pipe(Config.withDefault(Redacted.make(fallback)))
    : Config.Redacted(name);

const queueFor = (queues: readonly WorkloadQueueTopology[], workload: WorkloadName) => {
  const topology = queues.find((entry) => entry.workload === workload);
  if (!topology) throw new TypeError(`missing queue topology for ${workload}`);
  return topology.queue;
};

const assertAcceptedProviderClientId = (
  accepted: boolean,
  clientId: string | undefined,
  label: string,
) => {
  if (accepted && !clientId?.trim()) {
    throw new TypeError(`accepted ${label} provider configuration is incomplete`);
  }
};

const assertAcceptedProviderSecret = (
  secret: Redacted.Redacted<string> | undefined,
  label: string,
) => {
  if (secret === undefined || Redacted.value(secret).trim().length === 0) {
    throw new TypeError(`accepted ${label} provider configuration is incomplete`);
  }
};

export function automationWorkerResource(
  stage: ParsedStage,
  dependencies: {
    readonly assets: Bucket | undefined;
    readonly hyperdrive: { readonly system: Connection };
    readonly queues: readonly WorkloadQueueTopology[];
    readonly config?: AutomationWorkerConfig;
    readonly dev: boolean;
  },
) {
  return Effect.gen(function* () {
    const config: AutomationWorkerConfig = dependencies.config ?? defaultAutomationWorkerConfig;
    const useS3 = config.objectStorageProvider === "s3";
    if (config.providerAcceptance.instagramEngagement && !config.providerAcceptance.instagram) {
      throw new TypeError("INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED requires INSTAGRAM_LIVE_ACCEPTED");
    }
    if (config.providerAcceptance.threadsEngagement && !config.providerAcceptance.threads) {
      throw new TypeError("THREADS_ENGAGEMENT_LIVE_ACCEPTED requires THREADS_LIVE_ACCEPTED");
    }
    const facebookAccepted = config.providerAcceptance.facebook;
    const instagramAccepted =
      config.providerAcceptance.instagram || config.providerAcceptance.instagramEngagement;
    const threadsAccepted =
      config.providerAcceptance.threads || config.providerAcceptance.threadsEngagement;
    const tiktokAccepted = config.providerAcceptance.tiktok;
    const youtubeAccepted = config.providerAcceptance.youtube;
    assertAcceptedProviderClientId(facebookAccepted, config.providerClientIds.facebook, "Facebook");
    assertAcceptedProviderClientId(
      instagramAccepted,
      config.providerClientIds.instagram,
      "Instagram",
    );
    assertAcceptedProviderClientId(threadsAccepted, config.providerClientIds.threads, "Threads");
    assertAcceptedProviderClientId(tiktokAccepted, config.providerClientIds.tiktok, "TikTok");
    assertAcceptedProviderClientId(
      youtubeAccepted,
      config.providerClientIds.youtubeShorts,
      "YouTube",
    );
    const tokenEncryptionKey = yield* secretValue(
      "TOKEN_ENCRYPTION_KEY",
      "0123456789abcdef0123456789abcdef",
      dependencies.dev,
    );
    const r2AccessKeyId = useS3
      ? undefined
      : yield* secretValue("R2_ACCESS_KEY_ID", "local-r2-access-key", dependencies.dev);
    const r2SecretAccessKey = useS3
      ? undefined
      : yield* secretValue("R2_SECRET_ACCESS_KEY", "local-r2-secret-access-key", dependencies.dev);
    const s3AccessKeyId = useS3
      ? yield* secretValue("S3_ACCESS_KEY_ID", "local-s3-access-key", dependencies.dev)
      : undefined;
    const s3SecretAccessKey = useS3
      ? yield* secretValue("S3_SECRET_ACCESS_KEY", "local-s3-secret-access-key", dependencies.dev)
      : undefined;
    const facebookClientSecret = facebookAccepted
      ? yield* secretValue(
          "FACEBOOK_CLIENT_SECRET",
          "local-facebook-client-secret",
          dependencies.dev,
        )
      : undefined;
    const instagramClientSecret = instagramAccepted
      ? yield* secretValue(
          "INSTAGRAM_CLIENT_SECRET",
          "local-instagram-client-secret",
          dependencies.dev,
        )
      : undefined;
    const threadsClientSecret = threadsAccepted
      ? yield* secretValue("THREADS_CLIENT_SECRET", "local-threads-client-secret", dependencies.dev)
      : undefined;
    const tiktokClientSecret = tiktokAccepted
      ? yield* secretValue("TIKTOK_CLIENT_SECRET", "local-tiktok-client-secret", dependencies.dev)
      : undefined;
    const youtubeShortsClientSecret = youtubeAccepted
      ? yield* secretValue(
          "YOUTUBE_SHORTS_CLIENT_SECRET",
          "local-youtube-client-secret",
          dependencies.dev,
        )
      : undefined;
    if (facebookAccepted) assertAcceptedProviderSecret(facebookClientSecret, "Facebook");
    if (instagramAccepted) assertAcceptedProviderSecret(instagramClientSecret, "Instagram");
    if (threadsAccepted) assertAcceptedProviderSecret(threadsClientSecret, "Threads");
    if (tiktokAccepted) assertAcceptedProviderSecret(tiktokClientSecret, "TikTok");
    if (youtubeAccepted) assertAcceptedProviderSecret(youtubeShortsClientSecret, "YouTube");
    const mail = yield* Cloudflare.Email.SendEmail("MAIL", {
      allowedSenderAddresses: [config.mailFromAddress],
    });
    const queues = dependencies.queues;
    const storageEnv = useS3
      ? (() => {
          if (config.s3 === undefined) {
            throw new TypeError("automation worker S3 storage requires an s3 config");
          }
          if (s3AccessKeyId === undefined || s3SecretAccessKey === undefined) {
            throw new TypeError("automation worker S3 storage requires S3 credentials");
          }
          return {
            OBJECT_STORAGE_PROVIDER: "s3",
            S3_BUCKET: config.s3.bucket,
            S3_ENDPOINT: config.s3.endpoint,
            S3_FORCE_PATH_STYLE: String(config.s3.forcePathStyle),
            S3_REGION: config.s3.region,
            S3_ACCESS_KEY_ID: s3AccessKeyId,
            S3_SECRET_ACCESS_KEY: s3SecretAccessKey,
          };
        })()
      : (() => {
          if (dependencies.assets === undefined) {
            throw new TypeError(
              "automation worker requires the assets bucket unless S3 is enabled",
            );
          }
          if (r2AccessKeyId === undefined || r2SecretAccessKey === undefined) {
            throw new TypeError("automation worker R2 storage requires R2 credentials");
          }
          return {
            ASSETS: dependencies.assets,
            R2_ENDPOINT: "",
            R2_ENDPOINT_PATH_PREFIX: "",
            R2_ACCOUNT_ID: dependencies.assets.accountId,
            R2_BUCKET_NAME: dependencies.assets.bucketName,
            R2_ACCESS_KEY_ID: r2AccessKeyId,
            R2_SECRET_ACCESS_KEY: r2SecretAccessKey,
          };
        })();
    const optionalEnv = {
      ...(config.reportingPosthogHost === undefined
        ? {}
        : { REPORTING_POSTHOG_HOST: config.reportingPosthogHost }),
      ...(config.reportingPosthogProjectToken === undefined
        ? {}
        : { REPORTING_POSTHOG_PROJECT_TOKEN: config.reportingPosthogProjectToken }),
      ...(config.tiktokMediaUrlPrefix === undefined
        ? {}
        : { TIKTOK_MEDIA_URL_PREFIX: config.tiktokMediaUrlPrefix }),
      ...(config.providerClientIds.facebook === undefined
        ? {}
        : { FACEBOOK_CLIENT_ID: config.providerClientIds.facebook }),
      ...(config.providerClientIds.instagram === undefined
        ? {}
        : { INSTAGRAM_CLIENT_ID: config.providerClientIds.instagram }),
      ...(config.providerClientIds.threads === undefined
        ? {}
        : { THREADS_CLIENT_ID: config.providerClientIds.threads }),
      ...(config.providerClientIds.tiktok === undefined
        ? {}
        : { TIKTOK_CLIENT_KEY: config.providerClientIds.tiktok }),
      ...(config.providerClientIds.youtubeShorts === undefined
        ? {}
        : { YOUTUBE_SHORTS_CLIENT_ID: config.providerClientIds.youtubeShorts }),
      ...(config.providerAcceptance.facebook
        ? { FACEBOOK_CLIENT_SECRET: facebookClientSecret }
        : {}),
      ...(config.providerAcceptance.instagram || config.providerAcceptance.instagramEngagement
        ? { INSTAGRAM_CLIENT_SECRET: instagramClientSecret }
        : {}),
      ...(config.providerAcceptance.threads || config.providerAcceptance.threadsEngagement
        ? { THREADS_CLIENT_SECRET: threadsClientSecret }
        : {}),
      ...(config.providerAcceptance.tiktok ? { TIKTOK_CLIENT_SECRET: tiktokClientSecret } : {}),
      ...(config.providerAcceptance.youtube
        ? { YOUTUBE_SHORTS_CLIENT_SECRET: youtubeShortsClientSecret }
        : {}),
    };

    return yield* Cloudflare.Worker("AutomationWorker", {
      name: automationWorkerName(stage),
      main: automationWorkerEntry,
      compatibility: meltiplyWorkerCompatibility,
      observability: meltiplyWorkerObservability,
      workersDev: ephemeralWorkersDev(stage),
      ...(config.localDevMode === "external" ? { dev: { mode: "external" as const } } : {}),
      limits: { cpuMs: 300_000 },
      crons: ["0 * * * *", "0 0 * * *"],
      env: {
        ...storageEnv,
        DB_SYSTEM: dependencies.hyperdrive.system,
        MAIL: mail,
        REPLY_WORKFLOW: Cloudflare.Workflow("REPLY_WORKFLOW", {
          className: "ReplyWorkflow",
          workflowName: replyWorkflowName(stage),
        }),
        MEDIA_PROCESSOR: Cloudflare.Container("MediaProcessorContainer", {
          name: mediaProcessorName(stage),
          className: "MediaProcessorContainer",
          context: mediaProcessorContext,
          dockerfile: "Dockerfile",
          instanceType: "standard-3",
          maxInstances: 4,
          schedulingPolicy: "default",
        }),
        ANALYTICS_QUEUE: queueFor(queues, "analytics"),
        ASSET_PROCESSING_QUEUE: queueFor(queues, "asset-processing"),
        CHANNEL_REVOCATION_QUEUE: queueFor(queues, "channel-revocation"),
        COMMENTS_QUEUE: queueFor(queues, "comments"),
        NOTIFICATIONS_QUEUE: queueFor(queues, "notifications"),
        FACEBOOK_PUBLISH_QUEUE: queueFor(queues, "publish-facebook"),
        INSTAGRAM_PUBLISH_QUEUE: queueFor(queues, "publish-instagram"),
        THREADS_PUBLISH_QUEUE: queueFor(queues, "publish-threads"),
        TIKTOK_PUBLISH_QUEUE: queueFor(queues, "publish-tiktok"),
        YOUTUBE_PUBLISH_QUEUE: queueFor(queues, "publish-youtube"),
        REPLIES_QUEUE: queueFor(queues, "replies"),
        TOKEN_REFRESH_QUEUE: queueFor(queues, "token-refresh"),
        ENVIRONMENT: stage.stage,
        VERSION: config.version,
        APP_URL: config.appUrl,
        DEPLOYMENT_CATEGORY: "managed",
        LOG_SAMPLE_RATE: "0.1",
        MAIL_FROM_ADDRESS: config.mailFromAddress,
        MAIL_FROM_NAME: config.mailFromName,
        RECURRING_COMMENTS_ENABLED: "false",
        PUBLISH_BATCH_CONCURRENCY: "1",
        REPORTING_FORCED_OFF: "false",
        FACEBOOK_LIVE_ACCEPTED: String(config.providerAcceptance.facebook),
        INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED: String(config.providerAcceptance.instagramEngagement),
        INSTAGRAM_LIVE_ACCEPTED: String(config.providerAcceptance.instagram),
        THREADS_ENGAGEMENT_LIVE_ACCEPTED: String(config.providerAcceptance.threadsEngagement),
        THREADS_LIVE_ACCEPTED: String(config.providerAcceptance.threads),
        TIKTOK_LIVE_ACCEPTED: String(config.providerAcceptance.tiktok),
        YOUTUBE_LIVE_ACCEPTED: String(config.providerAcceptance.youtube),
        ...optionalEnv,
        TOKEN_ENCRYPTION_KEY: tokenEncryptionKey,
      },
    });
  });
}
