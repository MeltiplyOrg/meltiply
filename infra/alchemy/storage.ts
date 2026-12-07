import * as Cloudflare from "@alchemy.run/cloudflare";
import type { BucketCorsRule, BucketLifecycleRule } from "@alchemy.run/cloudflare/R2/Bucket";
import type { BucketEventNotificationRule } from "@alchemy.run/cloudflare/R2/BucketEventNotification";
import * as Effect from "effect/Effect";
import type { Input } from "alchemy/Input";
import * as RemovalPolicy from "alchemy/RemovalPolicy";

import type { ParsedStage } from "./stages";

export type StorageConfig = {
  readonly appUrl: string;
  readonly allowedOrigins: readonly string[];
  readonly jurisdiction: "default" | "eu" | "us" | "fedramp";
  readonly locationHint: "apac" | "eeur" | "enam" | "weur" | "wnam" | "oc";
  readonly multipartAbortAfterSeconds: number;
  readonly stagingObjectRetentionSeconds: number;
  readonly bucketName?: string;
  readonly eventNotification?: {
    readonly queueId: Input<string>;
    readonly rules: readonly BucketEventNotificationRule[];
  };
};

export const defaultStorageConfig = {
  appUrl: "https://staging.meltiply.com",
  allowedOrigins: [],
  jurisdiction: "default",
  locationHint: "enam",
  multipartAbortAfterSeconds: 86400,
  stagingObjectRetentionSeconds: 604800,
} satisfies StorageConfig;

const httpsOriginPattern = /^https:\/\/[a-z0-9][a-z0-9.-]*[a-z0-9]$/;

const validOrigin = (value: string) => {
  if (!httpsOriginPattern.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === url.host &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};

const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;

export function validateStorageConfig(config: StorageConfig): StorageConfig {
  if (!validOrigin(config.appUrl)) {
    throw new TypeError(
      "storage appUrl must be an HTTPS origin without a port, path, query, or fragment",
    );
  }
  for (const origin of config.allowedOrigins) {
    if (!validOrigin(origin)) {
      throw new TypeError("storage allowedOrigins must be explicit HTTPS origins");
    }
  }
  if (
    !positiveInteger(config.multipartAbortAfterSeconds) ||
    !positiveInteger(config.stagingObjectRetentionSeconds)
  ) {
    throw new TypeError("storage lifecycle ages must be positive safe integers");
  }
  return config;
}

export function assetsBucketName(stage: ParsedStage, override?: string) {
  const name = override ?? `meltiply-assets-${stage.stage}`;
  if (!name.endsWith(`-${stage.stage}`)) {
    throw new TypeError(`assets bucket name must end with -${stage.stage}`);
  }
  return name;
}

export function assetsCorsRules(config: StorageConfig): BucketCorsRule[] {
  return [
    {
      id: "direct-browser-upload",
      allowedMethods: ["GET", "PUT"],
      allowedOrigins: [...new Set([config.appUrl, ...config.allowedOrigins])].sort(),
      allowedHeaders: [
        "content-type",
        "content-length",
        "x-amz-checksum-sha256",
        "x-amz-date",
        "x-amz-content-sha256",
        "x-amz-security-token",
      ],
      exposeHeaders: ["etag", "x-amz-request-id"],
      maxAgeSeconds: 3600,
    },
  ];
}

export function assetsLifecycleRules(config: StorageConfig): BucketLifecycleRule[] {
  return [
    {
      id: "abort-incomplete-multipart",
      enabled: true,
      prefix: "",
      abortMultipartUploadsTransition: {
        condition: { type: "Age" as const, maxAge: config.multipartAbortAfterSeconds },
      },
    },
    {
      id: "expire-staging-objects",
      enabled: true,
      prefix: "staging/",
      deleteObjectsTransition: {
        condition: { type: "Age" as const, maxAge: config.stagingObjectRetentionSeconds },
      },
    },
  ];
}

export function retainsAssetsBucket(stage: ParsedStage) {
  return stage.kind === "staging" || stage.kind === "production";
}

export function assetsBucketResource(stage: ParsedStage, inputConfig: StorageConfig) {
  const config = validateStorageConfig(inputConfig);
  const bucket = Cloudflare.R2.Bucket("Assets", {
    name: assetsBucketName(stage, config.bucketName),
    storageClass: "Standard",
    jurisdiction: config.jurisdiction,
    locationHint: config.locationHint,
    cors: assetsCorsRules(config),
    lifecycleRules: assetsLifecycleRules(config),
    forceDestroy: stage.kind === "development" || stage.kind === "pull-request",
  });
  const retained = retainsAssetsBucket(stage) ? bucket.pipe(RemovalPolicy.retain()) : bucket;
  return Effect.gen(function* () {
    const assets = yield* retained;
    if (config.eventNotification) {
      yield* Cloudflare.R2.BucketEventNotification("AssetsEventNotification", {
        bucketName: assets.bucketName,
        queueId: config.eventNotification.queueId,
        rules: [...config.eventNotification.rules],
      });
    }
    return assets;
  });
}
