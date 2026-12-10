import { isDevelopmentEnvironment } from "@meltiply/domain";
import { mailSenderConfiguration } from "@meltiply/domain/mail-content";
import { objectStorageBindings } from "@meltiply/storage";
import { Context } from "effect";

import {
  AssetBucket,
  Automation,
  Database,
  OAuthState,
  objectStorageEnv,
  OutboundMail,
  type ApiBindings,
} from "./bindings";
import { deploymentSettings, requiresEmailVerification, type ApiWorkerEnv } from "./env";

export interface ReadinessComponent {
  name: string;
  status: "ready" | "unavailable";
}

const hasAuthSecret = (value: string | undefined) => (value?.trim().length ?? 0) >= 32;

function objectStorageComponents(env: ApiWorkerEnv, bindings: ApiBindings): ReadinessComponent[] {
  try {
    return objectStorageBindings(objectStorageEnv(env, Context.get(bindings, AssetBucket))).map(
      (binding) => ({ name: binding.name, status: binding.ready ? "ready" : "unavailable" }),
    );
  } catch {
    return [{ name: "OBJECT_STORAGE_PROVIDER", status: "unavailable" }];
  }
}

export function readinessComponents(
  env: ApiWorkerEnv,
  bindings: ApiBindings,
): ReadinessComponent[] {
  const database = Context.get(bindings, Database);
  const deployed = !isDevelopmentEnvironment(env.ENVIRONMENT);
  const requiresMail = requiresEmailVerification(env);
  const checks: [name: string, ready: boolean][] = [
    ["DB_SYSTEM", Boolean(database.system)],
    ["DB_AUTHENTICATED", Boolean(database.authenticated)],
    ["APP_URL", Boolean(env.APP_URL)],
    ["OAUTH_STATE", Context.get(bindings, OAuthState).bound],
    ["TOKEN_ENCRYPTION_KEY", Boolean(env.TOKEN_ENCRYPTION_KEY)],
  ];
  if (deployed) {
    checks.push(["BETTER_AUTH_SECRET", hasAuthSecret(env.BETTER_AUTH_SECRET)]);
    if (deploymentSettings(env).setupSecretRequired) {
      checks.push(["AUTH_SETUP_SECRET", (env.AUTH_SETUP_SECRET?.length ?? 0) >= 32]);
    }
    if (requiresMail) {
      checks.push(
        ["MAIL", Context.get(bindings, OutboundMail).bound],
        ["MAIL_FROM_ADDRESS", mailSenderConfiguration(env) !== undefined],
      );
    }
    checks.push(["AUTOMATION", Boolean(Context.get(bindings, Automation).relay)]);
  }
  return [
    ...checks.map(([name, ready]): ReadinessComponent => ({
      name,
      status: ready ? "ready" : "unavailable",
    })),
    ...objectStorageComponents(env, bindings),
  ];
}
