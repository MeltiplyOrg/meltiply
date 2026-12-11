import { DatabaseError, type Platform } from "@meltiply/domain";
import { ProviderService, type ProviderRegistry } from "@meltiply/providers";
import { StorageService } from "@meltiply/storage";
import { Effect } from "effect";

import type { Database } from "./bindings";
import { withSystemTransactionEffect } from "./database";
import { deploymentSettings, type ApiWorkerEnv } from "./env";
import { polarSettings, PolarUpstreamError, revokePolarSubscription } from "./polar";
import { tokenCipherFor } from "./token-credentials";

export class DeletionStepFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "DeletionStepFailure";
  }
}

const oauthRevocationMaxAttempts = 3;

export interface RunnerDependencies {
  readonly polarFetch: typeof fetch;
  readonly registry: ProviderRegistry;
}

function revokePolarForOrg(
  jobId: string,
  orgId: string,
  env: ApiWorkerEnv,
  polarFetch: typeof fetch,
): Effect.Effect<void, DeletionStepFailure | DatabaseError, Database> {
  return Effect.gen(function* () {
    const markDone = withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        yield* client.query(
          `UPDATE workspace_entitlements
           SET polar_subscription_id = NULL, subscription_status = 'canceled', updated_at = now()
           WHERE org_id = $1`,
          [orgId],
        );
        yield* client.query(
          `UPDATE workspace_deletion_jobs
           SET polar_revoked_at = COALESCE(polar_revoked_at, now()), updated_at = now()
           WHERE id = $1`,
          [jobId],
        );
      }),
    );
    if (deploymentSettings(env).mode !== "cloud") {
      yield* markDone;
      return;
    }
    const subscription = yield* withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        const result = yield* client.query<{ polar_subscription_id: string | null }>(
          "SELECT polar_subscription_id FROM workspace_entitlements WHERE org_id = $1",
          [orgId],
        );
        return result.rows[0]?.polar_subscription_id ?? null;
      }),
    );
    if (subscription === null) {
      yield* withSystemTransactionEffect((client) =>
        client.query(
          `UPDATE workspace_deletion_jobs
           SET polar_revoked_at = COALESCE(polar_revoked_at, now()), updated_at = now()
           WHERE id = $1`,
          [jobId],
        ),
      );
      return;
    }
    const settings = polarSettings(env);
    if (!settings.accessToken) {
      return yield* Effect.fail(new DeletionStepFailure("polar_not_configured"));
    }
    const outcome = yield* Effect.result(
      Effect.tryPromise({
        catch: (cause: unknown) =>
          cause instanceof PolarUpstreamError
            ? cause
            : new PolarUpstreamError(null, "Polar request failed."),
        try: () => revokePolarSubscription(settings, subscription, polarFetch),
      }),
    );
    if (outcome._tag === "Failure" && outcome.failure.status !== 404) {
      return yield* Effect.fail(new DeletionStepFailure("polar_revoke_failed"));
    }
    yield* markDone;
  });
}

interface RevocablePlatformAccountRow extends Record<string, unknown> {
  access_token: string;
  id: string;
  platform: Platform;
}

function revokeOAuthForOrg(
  jobId: string,
  orgId: string,
  env: ApiWorkerEnv,
  dependencies: RunnerDependencies,
  attemptCount: number,
): Effect.Effect<
  void,
  DeletionStepFailure | DatabaseError,
  Database | ProviderService
> {
  return Effect.gen(function* () {
    const accounts = yield* withSystemTransactionEffect((client) =>
      client.query<RevocablePlatformAccountRow>(
        "SELECT id, platform, access_token FROM platform_accounts WHERE org_id = $1 ORDER BY id ASC",
        [orgId],
      ),
    );
    const providers = yield* ProviderService;
    let revoked = 0;
    let failed = 0;
    for (const account of accounts.rows) {
      const adapter = dependencies.registry.get(account.platform);
      if (!adapter?.revoke) continue;
      const tokenOutcome = yield* Effect.result(
        Effect.tryPromise({
          catch: (cause: unknown) =>
            new DatabaseError({
              cause,
              message: "Platform credentials are temporarily unavailable.",
            }),
          try: async () => tokenCipherFor(env).decrypt(account.access_token),
        }),
      );
      if (tokenOutcome._tag === "Failure") {
        failed += 1;
        continue;
      }
      const revokeOutcome = yield* Effect.result(
        providers.revoke(account.platform, tokenOutcome.success),
      );
      if (revokeOutcome._tag === "Failure") failed += 1;
      else revoked += 1;
    }
    yield* withSystemTransactionEffect((client) =>
      client.query(
        `UPDATE workspace_deletion_jobs
         SET oauth_accounts_total = oauth_accounts_total + $2,
             oauth_revoked_count = oauth_revoked_count + $3,
             oauth_failed_count = oauth_failed_count + $4,
             updated_at = now()
         WHERE id = $1`,
        [jobId, accounts.rows.length, revoked, failed],
      ),
    );
    if (failed > 0 && attemptCount < oauthRevocationMaxAttempts) {
      return yield* Effect.fail(new DeletionStepFailure("oauth_revoke_failed"));
    }
    yield* withSystemTransactionEffect((client) =>
      client.query(
        `UPDATE workspace_deletion_jobs
         SET oauth_revoked_at = COALESCE(oauth_revoked_at, now()), updated_at = now()
         WHERE id = $1`,
        [jobId],
      ),
    );
  });
}

function purgeMediaForOrg(
  jobId: string,
  orgId: string,
): Effect.Effect<void, DeletionStepFailure | DatabaseError, Database | StorageService> {
  return Effect.gen(function* () {
    const keysResult = yield* withSystemTransactionEffect((client) =>
      client.query<{ object_key: string }>(
        `SELECT object_key FROM (
           SELECT r2_key AS object_key FROM asset_objects
           WHERE org_id = $1 AND status <> 'deleted' AND r2_key IS NOT NULL
           UNION ALL
           SELECT object_key FROM asset_upload_sessions
           WHERE org_id = $1 AND object_key IS NOT NULL
             AND status IN ('pending_upload', 'uploading', 'processing')
         ) AS keys`,
        [orgId],
      ),
    );
    const keys = [...new Set(keysResult.rows.map((row) => row.object_key))];
    const storage = yield* StorageService;
    const failures = yield* Effect.forEach(
      keys,
      (key) =>
        storage.delete(key).pipe(
          Effect.as(0),
          Effect.catch(() => Effect.succeed(1)),
        ),
      { concurrency: 8 },
    );
    const failed = failures.reduce((sum, value) => sum + value, 0);
    yield* withSystemTransactionEffect((client) =>
      client.query(
        `UPDATE workspace_deletion_jobs
         SET media_objects_total = media_objects_total + $2,
             media_deleted_count = media_deleted_count + $3,
             updated_at = now()
         WHERE id = $1`,
        [jobId, keys.length, keys.length - failed],
      ),
    );
    if (failed > 0) {
      return yield* Effect.fail(new DeletionStepFailure("media_purge_failed"));
    }
    yield* withSystemTransactionEffect((client) =>
      client.query(
        `UPDATE workspace_deletion_jobs
         SET media_purged_at = COALESCE(media_purged_at, now()), updated_at = now()
         WHERE id = $1`,
        [jobId],
      ),
    );
  });
}

export function teardownWorkspaceExternals(
  jobId: string,
  orgId: string,
  env: ApiWorkerEnv,
  dependencies: RunnerDependencies,
  attemptCount: number,
): Effect.Effect<
  void,
  DeletionStepFailure | DatabaseError,
  Database | ProviderService | StorageService
> {
  return Effect.gen(function* () {
    yield* revokePolarForOrg(jobId, orgId, env, dependencies.polarFetch);
    yield* revokeOAuthForOrg(jobId, orgId, env, dependencies, attemptCount);
    yield* purgeMediaForOrg(jobId, orgId);
  });
}

