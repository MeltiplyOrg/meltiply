import * as Cloudflare from "@alchemy.run/cloudflare";
import { isOutput, type Output } from "alchemy/Output";
import type { Connection } from "@alchemy.run/cloudflare/Hyperdrive/Connection";
import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import type { Worker, WorkerBindingProps } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Effect from "effect/Effect";

import { ApiWorker, apiWorkerImplementation } from "../../workers/api/src/alchemy-worker";
import type { ApiPlatformBindings } from "../../workers/api/src/bindings";
import { dnsStageSuffix } from "./dns-stage";
import {
  assertRedactedSecretLength,
  defaultManagedWorkerRuntimeConfig,
  localDevServer,
  managedRuntimeEnv,
  managedRuntimePlainVars,
  redactedSecretValue,
  type ManagedWorkerRuntimeConfig,
} from "./managed-worker";
import { oauthStateDurableObject } from "./state-worker";
import type { ParsedStage } from "./stages";
import {
  apiWorkersDev,
  meltiplyWorkerCompatibility,
  meltiplyWorkerObservability,
} from "./worker-defaults";

type ApiPlatformResources = {
  readonly [Name in keyof ApiPlatformBindings]: {
    readonly ASSETS: Bucket | undefined;
    readonly AUTOMATION: Worker;
    readonly DB_AUTHENTICATED: Connection;
    readonly DB_SYSTEM: Connection;
    readonly MAIL: Cloudflare.Email.SendEmail | undefined;
    readonly OAUTH_STATE: ReturnType<typeof oauthStateDurableObject>;
  }[Name];
};

export type ApiWorkerConfig = ManagedWorkerRuntimeConfig & {
  readonly accessPolicyAud?: string | Output<string>;
  readonly accessTeamDomain?: string;
  readonly allowedOrigins?: readonly string[];
  readonly localDevMode?: "worker" | "external";
  readonly operatorHostname?: string;
  readonly rolloutTraffic?: number;
};

export const defaultApiWorkerConfig = {
  ...defaultManagedWorkerRuntimeConfig,
} satisfies ApiWorkerConfig;

export function apiWorkerName(stage: ParsedStage) {
  if (stage.kind === "staging") return "meltiply-api";
  if (stage.kind === "production") return "meltiply-api-production";
  return `meltiply-api-${dnsStageSuffix(stage)}`;
}

const loopbackHostname = (hostname: string) =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";

const canonicalOrigin = (value: string, label: string, http: "never" | "loopback" | "any") => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`${label} must be an absolute HTTP or HTTPS origin`);
  }
  const canonical = url.origin;
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (value !== canonical && value !== `${canonical}/`)
  ) {
    throw new TypeError(
      `${label} must be a canonical origin without credentials, path, query, or fragment`,
    );
  }
  const httpAllowed = http === "any" || (http === "loopback" && loopbackHostname(url.hostname));
  if (url.protocol !== "https:" && !(url.protocol === "http:" && httpAllowed)) {
    throw new TypeError(`${label} must use HTTPS outside loopback-only development`);
  }
  return canonical;
};

function apiAllowedOrigins(config: ApiWorkerConfig) {
  const local = config.local !== undefined;
  const appOrigin = canonicalOrigin(
    config.appUrl,
    "api worker APP_URL",
    local ? "any" : "loopback",
  );
  const additional = (config.allowedOrigins ?? []).map((origin, index) =>
    canonicalOrigin(origin, `api worker ALLOWED_ORIGINS[${index}]`, local ? "any" : "never"),
  );
  return [...new Set([appOrigin, ...additional])].sort().join(",");
}

const accessEnv = (config: ApiWorkerConfig): WorkerBindingProps => {
  const values = [config.accessPolicyAud, config.accessTeamDomain, config.operatorHostname];
  if (values.some((value) => value !== undefined) && values.some((value) => value === undefined)) {
    throw new TypeError(
      "api worker Access policy AUD, team domain, and operator hostname must be configured together",
    );
  }
  if (config.accessPolicyAud === undefined) return {};
  if (
    (!isOutput(config.accessPolicyAud) && config.accessPolicyAud.trim() === "") ||
    config.accessTeamDomain === undefined ||
    config.operatorHostname === undefined ||
    config.operatorHostname.trim() === ""
  ) {
    throw new TypeError("api worker operator Access configuration is incomplete");
  }
  canonicalOrigin(config.accessTeamDomain, "api worker ACCESS_TEAM_DOMAIN", "never");
  return {
    ACCESS_POLICY_AUD: config.accessPolicyAud,
    ACCESS_TEAM_DOMAIN: config.accessTeamDomain,
    OPERATOR_HOSTNAME: config.operatorHostname,
  };
};

export function apiRolloutVersion(config: ApiWorkerConfig) {
  if (config.rolloutTraffic === undefined) return {};
  if (
    !Number.isInteger(config.rolloutTraffic) ||
    config.rolloutTraffic < 0 ||
    config.rolloutTraffic > 100
  ) {
    throw new TypeError("api worker rolloutTraffic must be an integer from 0 through 100");
  }
  return { version: { traffic: config.rolloutTraffic } };
}

export function apiWorkerResource(
  stage: ParsedStage,
  dependencies: {
    readonly assets: Bucket | undefined;
    readonly automationWorker: Worker;
    readonly hyperdrive: {
      readonly authenticated: Connection;
      readonly system: Connection;
    };
    readonly stateWorker: Worker;
    readonly config?: ApiWorkerConfig;
    readonly dev: boolean;
    readonly domain?: string;
  },
) {
  const config: ApiWorkerConfig = dependencies.config ?? defaultApiWorkerConfig;
  const props = Effect.gen(function* () {
    const runtimeEnv = yield* managedRuntimeEnv(
      "api worker",
      config,
      dependencies.assets,
      dependencies.dev,
    );
    const betterAuthSecret = yield* redactedSecretValue(
      "BETTER_AUTH_SECRET",
      "local-better-auth-secret-0123456789abcdef",
      dependencies.dev,
    );
    const authSetupSecret = yield* redactedSecretValue(
      "AUTH_SETUP_SECRET",
      "local-auth-setup-secret-0123456789abcdef",
      dependencies.dev,
    );
    assertRedactedSecretLength("BETTER_AUTH_SECRET", betterAuthSecret, 32);
    assertRedactedSecretLength("AUTH_SETUP_SECRET", authSetupSecret, 32);
    const mail =
      config.local?.mail === false
        ? undefined
        : yield* Cloudflare.Email.SendEmail("MAIL", {
            allowedSenderAddresses: [config.mailFromAddress],
          });
    const { ASSETS, MAIL, ...platform } = {
      ASSETS: config.objectStorageProvider === "s3" ? undefined : dependencies.assets,
      AUTOMATION: dependencies.automationWorker,
      DB_AUTHENTICATED: dependencies.hyperdrive.authenticated,
      DB_SYSTEM: dependencies.hyperdrive.system,
      MAIL: mail,
      OAUTH_STATE: oauthStateDurableObject(dependencies.stateWorker.workerName),
    } satisfies ApiPlatformResources;

    return {
      name: apiWorkerName(stage),
      main: config.local?.main ?? new URL("../../workers/api/src/alchemy.ts", import.meta.url).href,
      compatibility: meltiplyWorkerCompatibility,
      observability: meltiplyWorkerObservability,
      workersDev: apiWorkersDev(stage),
      ...localDevServer(config.local),
      ...(config.localDevMode === "external" ? { dev: { mode: "external" as const } } : {}),
      limits: { cpuMs: 30_000 },
      ...apiRolloutVersion(config),
      ...(dependencies.domain === undefined ? {} : { domain: dependencies.domain }),
      env: {
        ...runtimeEnv,
        ...platform,
        ...(ASSETS ? { ASSETS } : {}),
        ...(MAIL ? { MAIL } : {}),
        ...managedRuntimePlainVars(stage, config),
        ALLOWED_ORIGINS: apiAllowedOrigins(config),
        ...accessEnv(config),
        BETTER_AUTH_SECRET: betterAuthSecret,
        AUTH_SETUP_SECRET: authSetupSecret,
        ...config.local?.vars,
      },
    };
  });

  return Effect.gen(function* () {
    return yield* ApiWorker;
  }).pipe(Effect.provide(ApiWorker.make(props, apiWorkerImplementation)));
}
