import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Connection } from "@alchemy.run/cloudflare/Hyperdrive/Connection";
import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import type { Worker, WorkerBindingProps } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Effect from "effect/Effect";

import { dnsStageSuffix } from "./dns-stage";
import {
  assertRedactedSecretLength,
  defaultManagedWorkerRuntimeConfig,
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

const apiWorkerEntry = fileURLToPath(new URL("../../workers/api/src/index.ts", import.meta.url));

export type ApiWorkerConfig = ManagedWorkerRuntimeConfig & {
  readonly accessPolicyAud?: string;
  readonly accessTeamDomain?: string;
  readonly allowedOrigins?: readonly string[];
  readonly localDevMode?: "worker" | "external";
  readonly operatorHostname?: string;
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

const canonicalOrigin = (value: string, label: string, allowLoopbackHttp: boolean) => {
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
  if (
    url.protocol !== "https:" &&
    !(allowLoopbackHttp && url.protocol === "http:" && loopbackHostname(url.hostname))
  ) {
    throw new TypeError(`${label} must use HTTPS outside loopback-only development`);
  }
  return canonical;
};

function apiAllowedOrigins(config: ApiWorkerConfig) {
  const appOrigin = canonicalOrigin(config.appUrl, "api worker APP_URL", true);
  const additional = (config.allowedOrigins ?? []).map((origin, index) =>
    canonicalOrigin(origin, `api worker ALLOWED_ORIGINS[${index}]`, false),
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
    config.accessPolicyAud.trim() === "" ||
    config.accessTeamDomain === undefined ||
    config.operatorHostname === undefined ||
    config.operatorHostname.trim() === ""
  ) {
    throw new TypeError("api worker operator Access configuration is incomplete");
  }
  canonicalOrigin(config.accessTeamDomain, "api worker ACCESS_TEAM_DOMAIN", false);
  return {
    ACCESS_POLICY_AUD: config.accessPolicyAud,
    ACCESS_TEAM_DOMAIN: config.accessTeamDomain,
    OPERATOR_HOSTNAME: config.operatorHostname,
  };
};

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
  },
) {
  return Effect.gen(function* () {
    const config: ApiWorkerConfig = dependencies.config ?? defaultApiWorkerConfig;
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
    const mail = yield* Cloudflare.Email.SendEmail("MAIL", {
      allowedSenderAddresses: [config.mailFromAddress],
    });

    return yield* Cloudflare.Worker("ApiWorker", {
      name: apiWorkerName(stage),
      main: apiWorkerEntry,
      compatibility: meltiplyWorkerCompatibility,
      observability: meltiplyWorkerObservability,
      workersDev: apiWorkersDev(stage),
      ...(config.localDevMode === "external" ? { dev: { mode: "external" as const } } : {}),
      limits: { cpuMs: 30_000 },
      env: {
        ...runtimeEnv,
        DB_AUTHENTICATED: dependencies.hyperdrive.authenticated,
        DB_SYSTEM: dependencies.hyperdrive.system,
        MAIL: mail,
        OAUTH_STATE: oauthStateDurableObject(dependencies.stateWorker.workerName),
        AUTOMATION: dependencies.automationWorker,
        ...managedRuntimePlainVars(stage, config),
        ALLOWED_ORIGINS: apiAllowedOrigins(config),
        ...accessEnv(config),
        BETTER_AUTH_SECRET: betterAuthSecret,
        AUTH_SETUP_SECRET: authSetupSecret,
      },
    });
  });
}
