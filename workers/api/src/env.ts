import type { ProviderOriginSetting } from "@meltiply/providers";
import {
  isDevelopmentEnvironment,
  isLoopbackHostname,
  type WorkerEnvironment,
} from "@meltiply/domain";

export interface ApiWorkerEnv extends Partial<Record<ProviderOriginSetting, string>> {
  ACCESS_POLICY_AUD?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ALLOW_PUBLIC_SIGN_UP?: string;
  ALLOWED_ORIGINS?: string;
  BETTER_AUTH_SECRET?: string;
  AUTH_SETUP_SECRET?: string;
  APP_URL?: string;
  BETTER_AUTH_JWKS_URL?: string;
  DATABASE_POOL_MODE?: "request";
  DEPLOYMENT_CATEGORY?: string;
  DEPLOYMENT_MODE?: string;
  ENVIRONMENT: WorkerEnvironment;
  FACEBOOK_CLIENT_ID?: string;
  FACEBOOK_CLIENT_SECRET?: string;
  FACEBOOK_LIVE_ACCEPTED?: string;
  LOG_SAMPLE_RATE?: string;
  MAIL_FROM_ADDRESS?: string;
  MAIL_FROM_NAME?: string;
  REQUIRE_EMAIL_VERIFICATION?: string;
  REPORTING_FORCED_OFF?: string;
  REPORTING_POSTHOG_HOST?: string;
  REPORTING_POSTHOG_PROJECT_TOKEN?: string;
  INSTAGRAM_CLIENT_ID?: string;
  INSTAGRAM_CLIENT_SECRET?: string;
  INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED?: string;
  INSTAGRAM_LIVE_ACCEPTED?: string;
  OBJECT_STORAGE_PROVIDER?: string;
  OPERATOR_HOSTNAME?: string;
  POLAR_ACCESS_TOKEN?: string;
  POLAR_API_BASE_URL?: string;
  POLAR_PRODUCT_PRO_ID?: string;
  POLAR_PRODUCT_TEAM_ID?: string;
  POLAR_WEBHOOK_SECRET?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_ACCOUNT_ID?: string;
  R2_BUCKET_NAME?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_ENDPOINT?: string;
  R2_ENDPOINT_PATH_PREFIX?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_BUCKET?: string;
  S3_ENDPOINT?: string;
  S3_FORCE_PATH_STYLE?: string;
  S3_REGION?: string;
  S3_SECRET_ACCESS_KEY?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  TIKTOK_LIVE_ACCEPTED?: string;
  TIKTOK_MEDIA_URL_PREFIX?: string;
  THREADS_CLIENT_ID?: string;
  THREADS_CLIENT_SECRET?: string;
  THREADS_ENGAGEMENT_LIVE_ACCEPTED?: string;
  THREADS_LIVE_ACCEPTED?: string;
  VERSION: string;
  YOUTUBE_LIVE_ACCEPTED?: string;
  YOUTUBE_SHORTS_CLIENT_ID?: string;
  YOUTUBE_SHORTS_CLIENT_SECRET?: string;
}

export type DeploymentMode = "cloud" | "selfhost";

export function deploymentMode(env: Pick<ApiWorkerEnv, "DEPLOYMENT_MODE">): DeploymentMode {
  const raw = env.DEPLOYMENT_MODE?.trim().toLowerCase();
  if (!raw || raw === "selfhost") return "selfhost";
  if (raw === "cloud") return "cloud";
  throw new Error('DEPLOYMENT_MODE must be "selfhost" or "cloud"');
}

export function requiresEmailVerification(env: DeploymentSettingsEnv): boolean {
  if (deploymentMode(env) === "cloud") return true;
  if (env.ENVIRONMENT === "selfhost" && env.REQUIRE_EMAIL_VERIFICATION?.trim() === "false")
    return false;
  return !isDevelopmentEnvironment(env.ENVIRONMENT);
}

export interface DeploymentSettingsEnv {
  ALLOW_PUBLIC_SIGN_UP?: string;
  DEPLOYMENT_MODE?: string;
  ENVIRONMENT?: ApiWorkerEnv["ENVIRONMENT"];
  REQUIRE_EMAIL_VERIFICATION?: string;
}

// The one workspace model serves both deployment modes; DEPLOYMENT_MODE only
// picks defaults for the operator-visible settings below. Everything else
// (personal workspace per user, invitation joins, membership roles) is
// identical in selfhost and cloud.
export interface DeploymentSettings {
  // Cloud enforces workspace entitlements; selfhost is always unlimited.
  readonly entitlementsEnforced: boolean;
  readonly mode: DeploymentMode;
  // Sign-up without an invitation token (cloud default; selfhost opt-in).
  readonly openSignUp: boolean;
  readonly requireEmailVerification: boolean;
  // First-ever account needs AUTH_SETUP_SECRET and becomes Installation Owner.
  readonly setupSecretRequired: boolean;
}

export function deploymentSettings(env: DeploymentSettingsEnv): DeploymentSettings {
  const mode = deploymentMode(env);
  const cloud = mode === "cloud";
  return {
    entitlementsEnforced: cloud,
    mode,
    openSignUp: cloud || env.ALLOW_PUBLIC_SIGN_UP?.trim().toLowerCase() === "true",
    requireEmailVerification: requiresEmailVerification(env),
    setupSecretRequired: !cloud,
  };
}

export function applicationOrigin(env: ApiWorkerEnv): string {
  const configured = env.APP_URL?.trim();
  if (!configured) {
    throw new Error("APP_URL is required for the installation application origin");
  }
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("APP_URL must be an absolute installation origin");
  }
  const canonicalOrigin = url.origin;
  const configuredOrigin =
    configured === canonicalOrigin
      ? canonicalOrigin
      : configured === `${canonicalOrigin}/`
        ? canonicalOrigin
        : undefined;
  if (url.username || url.password || url.search || url.hash || configuredOrigin === undefined) {
    throw new Error(
      "APP_URL must be a canonical installation origin without credentials, path, query, or fragment",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("APP_URL must use HTTP or HTTPS");
  }
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new Error("APP_URL must use HTTPS outside loopback-only development");
  }
  return url.origin;
}
