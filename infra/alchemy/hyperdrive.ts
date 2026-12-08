import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import type { ParsedStage } from "./stages";

const localAuthenticatedDefault = Redacted.make(
  "postgres://meltiply_rls:meltiply_rls@127.0.0.1:5432/meltiply",
);
const localSystemDefault = Redacted.make(
  "postgres://meltiply_system:meltiply_system@127.0.0.1:5432/meltiply",
);

export function parsePostgresOrigin(value: Redacted.Redacted<string>, name: string) {
  let url;
  try {
    url = new URL(Redacted.value(value));
  } catch {
    throw new TypeError(`${name} must be a PostgreSQL connection URL`);
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new TypeError(`${name} must use postgres or postgresql`);
  }
  if (!url.username || !url.password || !url.hostname || url.pathname === "/") {
    throw new TypeError(`${name} must include user, password, host, and database`);
  }
  return {
    scheme: "postgres" as const,
    host: url.hostname,
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: Redacted.make(decodeURIComponent(url.password)),
  };
}

export function assertRoleUrlsDistinct(
  authenticatedUrl: Redacted.Redacted<string>,
  systemUrl: Redacted.Redacted<string>,
) {
  const authenticated = parsePostgresOrigin(
    authenticatedUrl,
    "MELTIPLY_AUTHENTICATED_DATABASE_URL",
  );
  const system = parsePostgresOrigin(systemUrl, "MELTIPLY_SYSTEM_DATABASE_URL");
  if (authenticated.user === system.user) {
    throw new TypeError("authenticated and system database roles must be distinct");
  }
  if (authenticated.user !== "meltiply_rls" || system.user !== "meltiply_system") {
    throw new TypeError("database URLs must connect as meltiply_rls and meltiply_system");
  }
  return { status: "verified" as const };
}

export class HyperdriveRoleVerificationError extends Data.TaggedError(
  "HyperdriveRoleVerificationError",
)<{ readonly message: string }> {}

export type HyperdriveUrls = {
  readonly authenticatedUrl: Redacted.Redacted<string>;
  readonly systemUrl: Redacted.Redacted<string>;
  readonly devAuthenticatedUrl: Redacted.Redacted<string>;
  readonly devSystemUrl: Redacted.Redacted<string>;
};

const withoutSecrets = (cause: unknown, urls: HyperdriveUrls) => {
  const message =
    cause instanceof Error ? cause.message : "unknown database role verification error";
  let safe = message;
  for (const url of [
    urls.authenticatedUrl,
    urls.systemUrl,
    urls.devAuthenticatedUrl,
    urls.devSystemUrl,
  ]) {
    const raw = decodeURIComponent(new URL(Redacted.value(url)).password);
    if (!raw) continue;
    safe = safe.split(raw).join("[redacted]").split(encodeURIComponent(raw)).join("[redacted]");
  }
  return safe;
};

export const roleVerificationEnvironment = (urls: HyperdriveUrls, dev: boolean) => ({
  MELTIPLY_AUTHENTICATED_DATABASE_URL: Redacted.value(
    dev ? urls.devAuthenticatedUrl : urls.authenticatedUrl,
  ),
  MELTIPLY_SYSTEM_DATABASE_URL: Redacted.value(dev ? urls.devSystemUrl : urls.systemUrl),
});

export const verifyDatabaseRoles = (urls: HyperdriveUrls, dev = false) =>
  Effect.tryPromise({
    catch: (cause) =>
      new HyperdriveRoleVerificationError({
        message: withoutSecrets(cause, urls),
      }),
    try: async () => {
      const { assertDatabaseRoles } = await import("../../scripts/lib/database-roles.mjs");
      await assertDatabaseRoles({
        environment: roleVerificationEnvironment(urls, dev),
      });
    },
  });

export function hyperdriveName(kind: "authenticated" | "system", stage: ParsedStage) {
  return `meltiply-${kind}-${stage.stage}`;
}

export const readHyperdriveUrls = Effect.gen(function* () {
  const authenticatedUrl = yield* Config.Redacted("MELTIPLY_AUTHENTICATED_DATABASE_URL");
  const systemUrl = yield* Config.Redacted("MELTIPLY_SYSTEM_DATABASE_URL");
  const devAuthenticatedUrl = yield* Config.Redacted(
    "MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL",
  ).pipe(Config.withDefault(localAuthenticatedDefault));
  const devSystemUrl = yield* Config.Redacted("MELTIPLY_DEV_SYSTEM_DATABASE_URL").pipe(
    Config.withDefault(localSystemDefault),
  );
  assertRoleUrlsDistinct(authenticatedUrl, systemUrl);
  assertRoleUrlsDistinct(devAuthenticatedUrl, devSystemUrl);
  return {
    authenticatedUrl,
    systemUrl,
    devAuthenticatedUrl,
    devSystemUrl,
  } satisfies HyperdriveUrls;
});

export function hyperdriveConnectionResources(stage: ParsedStage, urls: HyperdriveUrls) {
  const authenticated = Cloudflare.Hyperdrive.Connection("DB_AUTHENTICATED", {
    name: hyperdriveName("authenticated", stage),
    origin: parsePostgresOrigin(urls.authenticatedUrl, "MELTIPLY_AUTHENTICATED_DATABASE_URL"),
    caching: { disabled: true },
    originConnectionLimit: 20,
    dev: {
      ...parsePostgresOrigin(urls.devAuthenticatedUrl, "MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL"),
      sslmode: "disable" as const,
    },
  });
  const system = Cloudflare.Hyperdrive.Connection("DB_SYSTEM", {
    name: hyperdriveName("system", stage),
    origin: parsePostgresOrigin(urls.systemUrl, "MELTIPLY_SYSTEM_DATABASE_URL"),
    caching: { disabled: true },
    originConnectionLimit: 20,
    dev: {
      ...parsePostgresOrigin(urls.devSystemUrl, "MELTIPLY_DEV_SYSTEM_DATABASE_URL"),
      sslmode: "disable" as const,
    },
  });
  return Effect.all({ authenticated, system });
}
