import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import type { WorkerBindingProps } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import type { ParsedStage } from "./stages";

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

export type LocalWorkerRuntime = {
  readonly host: string;
  readonly port?: number;
  readonly main?: string;
  readonly mail: boolean;
  readonly vars: Readonly<Record<string, string | Redacted.Redacted<string>>>;
};

export function localDevServer(local: LocalWorkerRuntime | undefined) {
  if (local === undefined) return {};
  return {
    dev: {
      host: local.host,
      ...(local.port === undefined ? {} : { port: local.port, strictPort: true }),
    },
  };
}

export type ManagedWorkerRuntimeConfig = {
  readonly local?: LocalWorkerRuntime;
  readonly deploymentMode?: "cloud" | "selfhost";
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
  readonly reportingForcedOff?: boolean;
  readonly reportingPosthogHost?: string;
  readonly reportingPosthogProjectToken?: string;
  readonly tiktokMediaUrlPrefix?: string;
  readonly providerAcceptance: ProviderAcceptance;
  readonly providerClientIds: ProviderClientIds;
};

export const defaultManagedWorkerRuntimeConfig = {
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
} satisfies ManagedWorkerRuntimeConfig;

const providerClientIdRequirements = [
  { acceptance: "facebook", clientId: "facebook", label: "Facebook" },
  { acceptance: "instagram", clientId: "instagram", label: "Instagram" },
  { acceptance: "threads", clientId: "threads", label: "Threads" },
  { acceptance: "tiktok", clientId: "tiktok", label: "TikTok" },
  { acceptance: "youtube", clientId: "youtubeShorts", label: "YouTube" },
] as const;

function assertManagedWorkerRuntimeConfig(config: ManagedWorkerRuntimeConfig, workerLabel: string) {
  if (
    config.deploymentMode !== undefined &&
    config.deploymentMode !== "selfhost" &&
    config.deploymentMode !== "cloud"
  ) {
    throw new TypeError('DEPLOYMENT_MODE must be "selfhost" or "cloud"');
  }
  if (config.providerAcceptance.instagramEngagement && !config.providerAcceptance.instagram) {
    throw new TypeError("INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED requires INSTAGRAM_LIVE_ACCEPTED");
  }
  if (config.providerAcceptance.threadsEngagement && !config.providerAcceptance.threads) {
    throw new TypeError("THREADS_ENGAGEMENT_LIVE_ACCEPTED requires THREADS_LIVE_ACCEPTED");
  }
  for (const requirement of providerClientIdRequirements) {
    const clientId = config.providerClientIds[requirement.clientId];
    if (
      config.providerAcceptance[requirement.acceptance] &&
      (clientId === undefined || clientId.trim() === "")
    ) {
      throw new TypeError(`accepted ${requirement.label} provider configuration is incomplete`);
    }
  }
  if (
    (config.reportingPosthogHost === undefined) !==
    (config.reportingPosthogProjectToken === undefined)
  ) {
    throw new TypeError(
      `${workerLabel} reporting PostHog host and project token must be configured together`,
    );
  }
}

export const redactedSecretValue = (name: string, fallback: string, dev: boolean) =>
  dev
    ? Config.Redacted(name).pipe(Config.withDefault(Redacted.make(fallback)))
    : Config.Redacted(name);

export function assertRedactedSecretLength(
  name: string,
  secret: Redacted.Redacted<string>,
  minimumLength: number,
) {
  if (Redacted.value(secret).trim().length < minimumLength) {
    throw new TypeError(`${name} must be at least ${minimumLength} characters`);
  }
}

const assertAcceptedProviderSecret = (
  secret: Redacted.Redacted<string> | undefined,
  label: string,
) => {
  if (secret === undefined || Redacted.value(secret).trim().length === 0) {
    throw new TypeError(`accepted ${label} provider configuration is incomplete`);
  }
};

const objectStorageEnv = (
  workerLabel: string,
  config: ManagedWorkerRuntimeConfig,
  assets: Bucket | undefined,
  dev: boolean,
) =>
  Effect.gen(function* () {
    if (config.objectStorageProvider === "s3") {
      if (config.s3 === undefined) {
        throw new TypeError(`${workerLabel} S3 storage requires an s3 config`);
      }
      const accessKeyId = yield* redactedSecretValue(
        "S3_ACCESS_KEY_ID",
        "local-s3-access-key",
        dev,
      );
      const secretAccessKey = yield* redactedSecretValue(
        "S3_SECRET_ACCESS_KEY",
        "local-s3-secret-access-key",
        dev,
      );
      const env: WorkerBindingProps = {
        OBJECT_STORAGE_PROVIDER: "s3",
        S3_BUCKET: config.s3.bucket,
        S3_ENDPOINT: config.s3.endpoint,
        S3_FORCE_PATH_STYLE: String(config.s3.forcePathStyle),
        S3_REGION: config.s3.region,
        S3_ACCESS_KEY_ID: accessKeyId,
        S3_SECRET_ACCESS_KEY: secretAccessKey,
      };
      return env;
    }
    if (assets === undefined) {
      throw new TypeError(`${workerLabel} requires the assets bucket unless S3 is enabled`);
    }
    const accessKeyId = yield* redactedSecretValue("R2_ACCESS_KEY_ID", "local-r2-access-key", dev);
    const secretAccessKey = yield* redactedSecretValue(
      "R2_SECRET_ACCESS_KEY",
      "local-r2-secret-access-key",
      dev,
    );
    const env: WorkerBindingProps = {
      ASSETS: assets,
      R2_ENDPOINT: "",
      R2_ENDPOINT_PATH_PREFIX: "",
      R2_ACCOUNT_ID: assets.accountId,
      R2_BUCKET_NAME: assets.bucketName,
      R2_ACCESS_KEY_ID: accessKeyId,
      R2_SECRET_ACCESS_KEY: secretAccessKey,
    };
    return env;
  });

const providerRuntimeEnv = (config: ManagedWorkerRuntimeConfig, dev: boolean) =>
  Effect.gen(function* () {
    const facebookClientSecret = config.providerAcceptance.facebook
      ? yield* redactedSecretValue("FACEBOOK_CLIENT_SECRET", "local-facebook-client-secret", dev)
      : undefined;
    const instagramClientSecret =
      config.providerAcceptance.instagram || config.providerAcceptance.instagramEngagement
        ? yield* redactedSecretValue(
            "INSTAGRAM_CLIENT_SECRET",
            "local-instagram-client-secret",
            dev,
          )
        : undefined;
    const threadsClientSecret =
      config.providerAcceptance.threads || config.providerAcceptance.threadsEngagement
        ? yield* redactedSecretValue("THREADS_CLIENT_SECRET", "local-threads-client-secret", dev)
        : undefined;
    const tiktokClientSecret = config.providerAcceptance.tiktok
      ? yield* redactedSecretValue("TIKTOK_CLIENT_SECRET", "local-tiktok-client-secret", dev)
      : undefined;
    const youtubeShortsClientSecret = config.providerAcceptance.youtube
      ? yield* redactedSecretValue(
          "YOUTUBE_SHORTS_CLIENT_SECRET",
          "local-youtube-client-secret",
          dev,
        )
      : undefined;

    if (config.providerAcceptance.facebook) {
      assertAcceptedProviderSecret(facebookClientSecret, "Facebook");
    }
    if (config.providerAcceptance.instagram) {
      assertAcceptedProviderSecret(instagramClientSecret, "Instagram");
    }
    if (config.providerAcceptance.threads) {
      assertAcceptedProviderSecret(threadsClientSecret, "Threads");
    }
    if (config.providerAcceptance.tiktok) {
      assertAcceptedProviderSecret(tiktokClientSecret, "TikTok");
    }
    if (config.providerAcceptance.youtube) {
      assertAcceptedProviderSecret(youtubeShortsClientSecret, "YouTube");
    }

    return {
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
  });

export const managedRuntimeEnv = (
  workerLabel: string,
  config: ManagedWorkerRuntimeConfig,
  assets: Bucket | undefined,
  dev: boolean,
) =>
  Effect.gen(function* () {
    assertManagedWorkerRuntimeConfig(config, workerLabel);
    const storage = yield* objectStorageEnv(workerLabel, config, assets, dev);
    const provider = yield* providerRuntimeEnv(config, dev);
    const tokenEncryptionKey = yield* redactedSecretValue(
      "TOKEN_ENCRYPTION_KEY",
      "0123456789abcdef0123456789abcdef",
      dev,
    );
    const env: WorkerBindingProps = {
      ...storage,
      ...provider,
      TOKEN_ENCRYPTION_KEY: tokenEncryptionKey,
    };
    return env;
  });

export const managedRuntimePlainVars = (
  stage: ParsedStage,
  config: ManagedWorkerRuntimeConfig,
) => ({
  ENVIRONMENT: stage.stage,
  VERSION: config.version,
  APP_URL: config.appUrl,
  DEPLOYMENT_CATEGORY: "managed",
  DEPLOYMENT_MODE: config.deploymentMode ?? "selfhost",
  LOG_SAMPLE_RATE: "0.1",
  MAIL_FROM_ADDRESS: config.mailFromAddress,
  MAIL_FROM_NAME: config.mailFromName,
  REPORTING_FORCED_OFF: String(config.reportingForcedOff ?? false),
  FACEBOOK_LIVE_ACCEPTED: String(config.providerAcceptance.facebook),
  INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED: String(config.providerAcceptance.instagramEngagement),
  INSTAGRAM_LIVE_ACCEPTED: String(config.providerAcceptance.instagram),
  THREADS_ENGAGEMENT_LIVE_ACCEPTED: String(config.providerAcceptance.threadsEngagement),
  THREADS_LIVE_ACCEPTED: String(config.providerAcceptance.threads),
  TIKTOK_LIVE_ACCEPTED: String(config.providerAcceptance.tiktok),
  YOUTUBE_LIVE_ACCEPTED: String(config.providerAcceptance.youtube),
});
