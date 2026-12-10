import { LOCAL_R2_S3_CREDENTIALS, LOCAL_R2_S3_PATH } from "@alchemy.run/cloudflare/R2/LocalS3";
import * as Redacted from "effect/Redacted";

import type { LocalMediaProcessor } from "./automation-worker";
import type { LocalWorkerRuntime, ManagedWorkerRuntimeConfig } from "./managed-worker";
import { defaultMeltiplyStackConfig, type MeltiplyStackConfig } from "./stack";

export type LocalEnvironment = Readonly<Record<string, string | undefined>>;

const forwardedNames = [
  "ACCESS_POLICY_AUD",
  "ACCESS_TEAM_DOMAIN",
  "BETTER_AUTH_JWKS_URL",
  "DATABASE_POOL_MODE",
  "DEPLOYMENT_CATEGORY",
  "DEPLOYMENT_MODE",
  "FACEBOOK_CLIENT_ID",
  "FACEBOOK_CLIENT_SECRET",
  "FACEBOOK_LIVE_ACCEPTED",
  "INSTAGRAM_CLIENT_ID",
  "INSTAGRAM_CLIENT_SECRET",
  "INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED",
  "INSTAGRAM_LIVE_ACCEPTED",
  "LOG_SAMPLE_RATE",
  "OPERATOR_HOSTNAME",
  "PUBLISH_BATCH_CONCURRENCY",
  "RECURRING_COMMENTS_ENABLED",
  "REPORTING_FORCED_OFF",
  "REPORTING_POSTHOG_HOST",
  "REPORTING_POSTHOG_PROJECT_TOKEN",
  "REQUIRE_EMAIL_VERIFICATION",
  "THREADS_CLIENT_ID",
  "THREADS_CLIENT_SECRET",
  "THREADS_ENGAGEMENT_LIVE_ACCEPTED",
  "THREADS_LIVE_ACCEPTED",
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "TIKTOK_LIVE_ACCEPTED",
  "TIKTOK_MEDIA_URL_PREFIX",
  "YOUTUBE_LIVE_ACCEPTED",
  "YOUTUBE_SHORTS_CLIENT_ID",
  "YOUTUBE_SHORTS_CLIENT_SECRET",
] as const;

const acceptanceVars = {
  DEPLOYMENT_CATEGORY: "selfhosted",
  REPORTING_FORCED_OFF: "false",
  REPORTING_POSTHOG_HOST: "http://127.0.0.1:9787",
  REPORTING_POSTHOG_PROJECT_TOKEN: "phc_localacceptance0000000000",
  VERSION: "1.0.0-acceptance.0",
};

const value = (env: LocalEnvironment, name: string) => env[name]?.trim() || undefined;

function port(env: LocalEnvironment, name: string, fallback: number) {
  const declared = Number(value(env, name) ?? fallback);
  if (!Number.isInteger(declared) || declared < 1 || declared > 65_535) {
    throw new TypeError(`${name} must be a TCP port`);
  }
  return declared;
}

function flag(env: LocalEnvironment, name: string, fallback: boolean) {
  const declared = value(env, name) ?? String(fallback);
  if (declared !== "true" && declared !== "false") {
    throw new TypeError(`${name} must be true or false`);
  }
  return declared === "true";
}

function forwardedVars(env: LocalEnvironment) {
  const names = [
    ...forwardedNames,
    ...Object.keys(env).filter((name) => name.startsWith("PROVIDER_ORIGIN_")),
  ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const declared = value(env, name);
      return declared === undefined ? [] : [[name, Redacted.make(declared)]];
    }),
  );
}

interface LocalObjectStorageSelection {
  readonly runtime: Pick<ManagedWorkerRuntimeConfig, "objectStorageProvider" | "s3">;
  readonly vars: LocalWorkerRuntime["vars"];
}

function objectStorage(env: LocalEnvironment, apiOrigin: string): LocalObjectStorageSelection {
  if (value(env, "OBJECT_STORAGE_PROVIDER") !== "s3") {
    return {
      runtime: { objectStorageProvider: "r2" as const },
      vars: {
        R2_ENDPOINT: apiOrigin,
        R2_ENDPOINT_PATH_PREFIX: LOCAL_R2_S3_PATH,
        R2_ACCESS_KEY_ID: Redacted.make(LOCAL_R2_S3_CREDENTIALS.accessKeyId),
        R2_SECRET_ACCESS_KEY: Redacted.make(LOCAL_R2_S3_CREDENTIALS.secretAccessKey),
      },
    };
  }
  const bucket = value(env, "S3_BUCKET");
  const endpoint = value(env, "S3_ENDPOINT");
  if (bucket === undefined || endpoint === undefined) {
    throw new TypeError("OBJECT_STORAGE_PROVIDER=s3 requires S3_BUCKET and S3_ENDPOINT");
  }
  return {
    runtime: {
      objectStorageProvider: "s3" as const,
      s3: {
        bucket,
        endpoint,
        forcePathStyle: value(env, "S3_FORCE_PATH_STYLE") !== "false",
        region: value(env, "S3_REGION") ?? "us-east-1",
      },
    },
    vars: {},
  };
}

function mediaProcessor(
  env: LocalEnvironment,
  apiOrigin: string,
  hostArchitecture: string,
): LocalMediaProcessor {
  if (!flag(env, "MELTIPLY_DEV_CONTAINERS", true)) return { enabled: false };
  const native = value(env, "ALCHEMY_LOCAL_CONTAINER_PLATFORM") === "host";
  const architecture = hostArchitecture === "arm64" ? "arm64" : "amd64";
  return {
    enabled: true,
    buildArgs: native ? { PROCESSOR_PLATFORM: `linux/${architecture}` } : {},
    env: { MELTIPLY_LOCAL_STORAGE_ORIGIN: apiOrigin },
  };
}

const acceptanceEntry = (worker: "api" | "automation") =>
  new URL(`../../workers/${worker}/test-support/alchemy.ts`, import.meta.url).href;

export function localStackConfig(
  env: LocalEnvironment,
  hostArchitecture: string = process.arch,
): MeltiplyStackConfig {
  const apiPort = port(env, "MELTIPLY_API_PORT", 8787);
  const appPort = port(env, "MELTIPLY_FRONTEND_PORT", 3000);
  const publicPort = port(env, "PUBLIC_SITE_DEV_PORT", 4321);
  const acceptance = flag(env, "MELTIPLY_DEV_ACCEPTANCE", false);
  const apiHost = value(env, "MELTIPLY_API_HOST") ?? "127.0.0.1";
  const siteHost = value(env, "FRONTEND_DEV_HOST") ?? "127.0.0.1";
  const appUrl = value(env, "APP_URL") ?? `http://localhost:${appPort}`;
  const publicSiteUrl = value(env, "PUBLIC_SITE_URL") ?? `http://localhost:${publicPort}`;
  const version = value(env, "VERSION") ?? defaultMeltiplyStackConfig.api.version;
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const storage = objectStorage(env, apiOrigin);
  const processor = mediaProcessor(env, apiOrigin, hostArchitecture);
  if (acceptance && !processor.enabled) {
    throw new TypeError("acceptance runs require MELTIPLY_DEV_CONTAINERS=true");
  }

  const declaredMode = value(env, "DEPLOYMENT_MODE");
  if (declaredMode !== undefined && declaredMode !== "selfhost" && declaredMode !== "cloud") {
    throw new TypeError('DEPLOYMENT_MODE must be "selfhost" or "cloud"');
  }
  const runtime = {
    ...defaultMeltiplyStackConfig.api,
    ...storage.runtime,
    ...(declaredMode === undefined ? {} : { deploymentMode: declaredMode }),
    appUrl,
    version,
    mailFromAddress: value(env, "MAIL_FROM_ADDRESS") ?? "no-reply@meltiply.local",
    mailFromName: value(env, "MAIL_FROM_NAME") ?? "Meltiply Local",
  } satisfies ManagedWorkerRuntimeConfig;
  const workerRuntime = (worker: "api" | "automation"): LocalWorkerRuntime => ({
    // Only the browser-facing API may follow a network-wide dev host; the
    // queue-only automation Worker stays on loopback.
    host: worker === "automation" ? "127.0.0.1" : apiHost,
    mail: !acceptance,
    ...(acceptance ? { main: acceptanceEntry(worker) } : {}),
    vars: {
      ENVIRONMENT: "local",
      DEPLOYMENT_CATEGORY: "selfhosted",
      LOG_SAMPLE_RATE: "1",
      BETTER_AUTH_JWKS_URL: `${apiOrigin}/api/auth/jwks`,
      ...forwardedVars(env),
      ...storage.vars,
      ...(acceptance ? acceptanceVars : {}),
    },
  });

  return {
    ...defaultMeltiplyStackConfig,
    queues: { ...defaultMeltiplyStackConfig.queues, attachConsumers: true, deliveryPaused: false },
    automation: {
      ...runtime,
      local: workerRuntime("automation"),
      localMediaProcessor: processor,
    },
    api: {
      ...runtime,
      allowedOrigins: (value(env, "ALLOWED_ORIGINS") ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
      local: { ...workerRuntime("api"), port: apiPort },
    },
    frontends: {
      version,
      appUrl,
      publicSiteUrl,
      localApp: { host: siteHost, port: appPort },
      localPublicSite: { host: siteHost, port: publicPort },
    },
  };
}
