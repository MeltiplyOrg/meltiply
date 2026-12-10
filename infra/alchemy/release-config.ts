import { defaultMeltiplyStackConfig, type MeltiplyStackConfig } from "./stack";

const booleanEnv = (value: string | undefined, name: string) => {
  if (value === undefined || value === "") return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new TypeError(`${name} must be true or false`);
};

const optional = (value: string | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const providerFlag = (env: NodeJS.ProcessEnv, name: string) => booleanEnv(env[name], name) ?? false;

const commaList = (value: string | undefined) =>
  value === undefined
    ? []
    : value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");

const jurisdictionValues = ["default", "eu", "us", "fedramp"] as const;
const locationHintValues = ["apac", "eeur", "enam", "weur", "wnam", "oc"] as const;

const isJurisdiction = (value: string): value is (typeof jurisdictionValues)[number] =>
  (jurisdictionValues as readonly string[]).includes(value);
const isLocationHint = (value: string): value is (typeof locationHintValues)[number] =>
  (locationHintValues as readonly string[]).includes(value);

function protectedAppHostnamesFromEnv(value: string | undefined) {
  if (value === undefined || value.trim() === "") return undefined;
  const hostnames: Record<string, string> = {};
  for (const entry of commaList(value)) {
    const separator = entry.indexOf("=");
    const environment = separator === -1 ? "" : entry.slice(0, separator).trim();
    const hostname = separator === -1 ? "" : entry.slice(separator + 1).trim();
    if (environment === "" || hostname === "" || environment in hostnames) {
      throw new TypeError(
        "MELTIPLY_PROTECTED_APP_HOSTNAMES must be comma-separated environment=hostname pairs",
      );
    }
    hostnames[environment] = hostname;
  }
  return hostnames;
}

function rateLimitFromEnv(value: string | undefined) {
  if (value === undefined || value.trim() === "") return undefined;
  const rate = Number(value);
  if (!Number.isInteger(rate) || rate < 1) {
    throw new TypeError("MELTIPLY_RATE_LIMIT_REQUESTS_PER_MINUTE must be a positive integer");
  }
  return rate;
}

function runtimeConfigFromEnv(env: NodeJS.ProcessEnv) {
  const deploymentMode = optional(env.MELTIPLY_DEPLOYMENT_MODE) ?? "selfhost";
  if (deploymentMode !== "selfhost" && deploymentMode !== "cloud") {
    throw new TypeError("MELTIPLY_DEPLOYMENT_MODE must be selfhost or cloud");
  }
  const objectStorageProvider = optional(env.MELTIPLY_OBJECT_STORAGE_PROVIDER) ?? "r2";
  if (objectStorageProvider !== "r2" && objectStorageProvider !== "s3") {
    throw new TypeError("MELTIPLY_OBJECT_STORAGE_PROVIDER must be r2 or s3");
  }
  const s3 =
    objectStorageProvider === "s3"
      ? {
          bucket: optional(env.MELTIPLY_S3_BUCKET) ?? "",
          endpoint: optional(env.MELTIPLY_S3_ENDPOINT) ?? "",
          forcePathStyle:
            booleanEnv(env.MELTIPLY_S3_FORCE_PATH_STYLE, "MELTIPLY_S3_FORCE_PATH_STYLE") ?? true,
          region: optional(env.MELTIPLY_S3_REGION) ?? "us-east-1",
        }
      : undefined;
  if (s3 && (!s3.bucket || !s3.endpoint)) {
    throw new TypeError("S3 object storage requires MELTIPLY_S3_BUCKET and MELTIPLY_S3_ENDPOINT");
  }
  return {
    deploymentMode,
    appUrl: optional(env.MELTIPLY_APP_URL) ?? defaultMeltiplyStackConfig.api.appUrl,
    version: optional(env.MELTIPLY_VERSION) ?? defaultMeltiplyStackConfig.api.version,
    mailFromAddress:
      optional(env.MELTIPLY_MAIL_FROM_ADDRESS) ?? defaultMeltiplyStackConfig.api.mailFromAddress,
    mailFromName:
      optional(env.MELTIPLY_MAIL_FROM_NAME) ?? defaultMeltiplyStackConfig.api.mailFromName,
    objectStorageProvider,
    ...(s3 ? { s3 } : {}),
    reportingForcedOff:
      booleanEnv(env.MELTIPLY_REPORTING_FORCED_OFF, "MELTIPLY_REPORTING_FORCED_OFF") ?? false,
    ...(optional(env.MELTIPLY_REPORTING_POSTHOG_HOST)
      ? { reportingPosthogHost: optional(env.MELTIPLY_REPORTING_POSTHOG_HOST) }
      : {}),
    ...(optional(env.MELTIPLY_REPORTING_POSTHOG_PROJECT_TOKEN)
      ? { reportingPosthogProjectToken: optional(env.MELTIPLY_REPORTING_POSTHOG_PROJECT_TOKEN) }
      : {}),
    ...(optional(env.MELTIPLY_TIKTOK_MEDIA_URL_PREFIX)
      ? { tiktokMediaUrlPrefix: optional(env.MELTIPLY_TIKTOK_MEDIA_URL_PREFIX) }
      : {}),
    providerAcceptance: {
      facebook: providerFlag(env, "FACEBOOK_LIVE_ACCEPTED"),
      instagram: providerFlag(env, "INSTAGRAM_LIVE_ACCEPTED"),
      instagramEngagement: providerFlag(env, "INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED"),
      threads: providerFlag(env, "THREADS_LIVE_ACCEPTED"),
      threadsEngagement: providerFlag(env, "THREADS_ENGAGEMENT_LIVE_ACCEPTED"),
      tiktok: providerFlag(env, "TIKTOK_LIVE_ACCEPTED"),
      youtube: providerFlag(env, "YOUTUBE_LIVE_ACCEPTED"),
    },
    providerClientIds: {
      ...(optional(env.FACEBOOK_CLIENT_ID) ? { facebook: optional(env.FACEBOOK_CLIENT_ID) } : {}),
      ...(optional(env.INSTAGRAM_CLIENT_ID)
        ? { instagram: optional(env.INSTAGRAM_CLIENT_ID) }
        : {}),
      ...(optional(env.THREADS_CLIENT_ID) ? { threads: optional(env.THREADS_CLIENT_ID) } : {}),
      ...(optional(env.TIKTOK_CLIENT_KEY) ? { tiktok: optional(env.TIKTOK_CLIENT_KEY) } : {}),
      ...(optional(env.YOUTUBE_SHORTS_CLIENT_ID)
        ? { youtubeShorts: optional(env.YOUTUBE_SHORTS_CLIENT_ID) }
        : {}),
    },
  } as const;
}

export function meltiplyStackConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MeltiplyStackConfig {
  const rolloutValue = env.MELTIPLY_API_ROLLOUT_PERCENTAGE;
  const rolloutTraffic =
    rolloutValue === undefined || rolloutValue === "" ? undefined : Number(rolloutValue);
  if (
    rolloutTraffic !== undefined &&
    (!Number.isInteger(rolloutTraffic) || rolloutTraffic < 0 || rolloutTraffic > 100)
  ) {
    throw new TypeError("MELTIPLY_API_ROLLOUT_PERCENTAGE must be an integer from 0 through 100");
  }
  const deliveryPaused = booleanEnv(
    env.MELTIPLY_QUEUE_DELIVERY_PAUSED,
    "MELTIPLY_QUEUE_DELIVERY_PAUSED",
  );
  const attachConsumers = booleanEnv(
    env.MELTIPLY_ATTACH_QUEUE_CONSUMERS,
    "MELTIPLY_ATTACH_QUEUE_CONSUMERS",
  );
  const attachCustomDomains = booleanEnv(
    env.MELTIPLY_ATTACH_CUSTOM_DOMAINS,
    "MELTIPLY_ATTACH_CUSTOM_DOMAINS",
  );
  const jurisdiction = optional(env.MELTIPLY_R2_JURISDICTION);
  if (jurisdiction !== undefined && !isJurisdiction(jurisdiction)) {
    throw new TypeError(`MELTIPLY_R2_JURISDICTION must be one of ${jurisdictionValues.join(", ")}`);
  }
  const locationHint = optional(env.MELTIPLY_R2_LOCATION_HINT);
  if (locationHint !== undefined && !isLocationHint(locationHint)) {
    throw new TypeError(
      `MELTIPLY_R2_LOCATION_HINT must be one of ${locationHintValues.join(", ")}`,
    );
  }
  const protectedAppHostnames = protectedAppHostnamesFromEnv(env.MELTIPLY_PROTECTED_APP_HOSTNAMES);
  const rateLimitRequestsPerMinute = rateLimitFromEnv(env.MELTIPLY_RATE_LIMIT_REQUESTS_PER_MINUTE);
  return {
    ...defaultMeltiplyStackConfig,
    storage: {
      ...defaultMeltiplyStackConfig.storage,
      appUrl: optional(env.MELTIPLY_APP_URL) ?? defaultMeltiplyStackConfig.storage.appUrl,
      allowedOrigins: commaList(env.MELTIPLY_ALLOWED_ORIGINS),
      ...(jurisdiction === undefined ? {} : { jurisdiction }),
      ...(locationHint === undefined ? {} : { locationHint }),
    },
    queues: {
      ...defaultMeltiplyStackConfig.queues,
      ...(deliveryPaused === undefined ? {} : { deliveryPaused }),
      ...(attachConsumers === undefined ? {} : { attachConsumers }),
    },
    api: {
      ...runtimeConfigFromEnv(env),
      ...(rolloutTraffic === undefined ? {} : { rolloutTraffic }),
    },
    automation: {
      ...runtimeConfigFromEnv(env),
    },
    frontends: {
      version: optional(env.MELTIPLY_VERSION) ?? defaultMeltiplyStackConfig.frontends.version,
      ...(optional(env.MELTIPLY_FRONTEND_APP_URL)
        ? { appUrl: optional(env.MELTIPLY_FRONTEND_APP_URL) }
        : {}),
      ...(optional(env.MELTIPLY_PUBLIC_SITE_URL)
        ? { publicSiteUrl: optional(env.MELTIPLY_PUBLIC_SITE_URL) }
        : {}),
    },
    edge: {
      ...defaultMeltiplyStackConfig.edge,
      ...(attachCustomDomains === undefined ? {} : { attachCustomDomains }),
      ...(env.CLOUDFLARE_ZONE_ID ? { zoneId: env.CLOUDFLARE_ZONE_ID } : {}),
      ...(booleanEnv(env.MELTIPLY_MANAGE_ZONE_SECURITY, "MELTIPLY_MANAGE_ZONE_SECURITY") ===
      undefined
        ? {}
        : {
            manageZoneSecurity: booleanEnv(
              env.MELTIPLY_MANAGE_ZONE_SECURITY,
              "MELTIPLY_MANAGE_ZONE_SECURITY",
            ),
          }),
      ...(optional(env.MELTIPLY_MANAGED_WAF_RULESET_ID)
        ? { managedWafRulesetId: optional(env.MELTIPLY_MANAGED_WAF_RULESET_ID) }
        : {}),
      ...(protectedAppHostnames === undefined ? {} : { protectedAppHostnames }),
      ...(rateLimitRequestsPerMinute === undefined ? {} : { rateLimitRequestsPerMinute }),
      operatorAccess: {
        enabled:
          booleanEnv(env.MELTIPLY_OPERATOR_ACCESS_ENABLED, "MELTIPLY_OPERATOR_ACCESS_ENABLED") ??
          false,
        ...(optional(env.MELTIPLY_OPERATOR_HOSTNAME)
          ? { hostname: optional(env.MELTIPLY_OPERATOR_HOSTNAME) }
          : {}),
        ...(optional(env.MELTIPLY_OPERATOR_EMAIL_DOMAINS)
          ? {
              emailDomains: optional(env.MELTIPLY_OPERATOR_EMAIL_DOMAINS)
                ?.split(",")
                .map((domain) => domain.trim()),
            }
          : {}),
        ...(commaList(env.MELTIPLY_OPERATOR_ACCESS_TAGS).length > 0
          ? { tags: commaList(env.MELTIPLY_OPERATOR_ACCESS_TAGS) }
          : {}),
      },
    },
  };
}
