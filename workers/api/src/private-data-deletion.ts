import type { EffectTransactionClient } from "@meltiply/database";
import type { DatabaseError } from "@meltiply/domain";
import type { ProviderService } from "@meltiply/providers";
import type { StorageService } from "@meltiply/storage";
import { Effect } from "effect";

import type { Database } from "./bindings";
import {
  DeletionStepFailure,
  teardownWorkspaceExternals,
  type RunnerDependencies,
} from "./private-data-teardown";
import { withSystemTransactionEffect } from "./database";
import { type ApiWorkerEnv } from "./env";

function personalSlugFor(userId: string): string {
  return `workspace-${userId.replaceAll("-", "")}`;
}

export interface DeletionJobRow extends Record<string, unknown> {
  attempt_count: number;
  created_at: Date | string;
  database_deleted_at: Date | string | null;
  id: string;
  last_error_code: string | null;
  media_deleted_count: number;
  media_objects_total: number;
  media_purged_at: Date | string | null;
  oauth_accounts_total: number;
  oauth_failed_count: number;
  oauth_revoked_at: Date | string | null;
  oauth_revoked_count: number;
  org_id: string | null;
  polar_revoked_at: Date | string | null;
  requested_by_user_id: string;
  scope: "account" | "workspace";
  status: "completed" | "failed" | "pending" | "running";
  updated_at: Date | string;
}

export const deletionJobColumns = `id, scope, org_id, requested_by_user_id, status, attempt_count,
  polar_revoked_at, oauth_revoked_at, media_purged_at, database_deleted_at,
  oauth_accounts_total, oauth_revoked_count, oauth_failed_count,
  media_objects_total, media_deleted_count, last_error_code, created_at, updated_at`;



function markJobFailed(
  jobId: string,
  code: string,
): Effect.Effect<void, DatabaseError, Database> {
  return withSystemTransactionEffect((client) =>
    client
      .query(
        `UPDATE workspace_deletion_jobs
         SET status = 'failed', last_error_code = $2, lease_expires_at = NULL, updated_at = now()
         WHERE id = $1 AND status IN ('pending', 'running')`,
        [jobId, code],
      )
      .pipe(Effect.asVoid),
  );
}

function claimJob(
  jobId: string,
): Effect.Effect<DeletionJobRow | null, DatabaseError, Database> {
  return withSystemTransactionEffect((client) =>
    Effect.gen(function* () {
      const result = yield* client.query<DeletionJobRow>(
        `UPDATE workspace_deletion_jobs
         SET status = 'running', attempt_count = attempt_count + 1,
             lease_expires_at = now() + interval '10 minutes', updated_at = now()
         WHERE id = $1
           AND (status IN ('pending', 'failed')
                OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < now()))
         RETURNING ${deletionJobColumns}`,
        [jobId],
      );
      return result.rows[0] ?? null;
    }),
  );
}

function deleteUserRows(
  client: EffectTransactionClient,
  userId: string,
): Effect.Effect<void, DatabaseError> {
  return Effect.gen(function* () {
    const result = yield* client.query<{ auth_user_id: string }>(
      "SELECT auth_user_id FROM users WHERE id = $1",
      [userId],
    );
    const authUserId = result.rows[0]?.auth_user_id;
    yield* client.query("DELETE FROM users WHERE id = $1", [userId]);
    if (authUserId) {
      yield* client.query('DELETE FROM "user" WHERE id = $1', [authUserId]);
    }
  });
}

function finalizeWorkspaceDeletion(
  job: DeletionJobRow,
): Effect.Effect<void, DeletionStepFailure | DatabaseError, Database> {
  const orgId = job.org_id;
  if (orgId === null) {
    return Effect.fail(new DeletionStepFailure("deletion_failed"));
  }
  return withSystemTransactionEffect((client) =>
    Effect.gen(function* () {
      const orgResult = yield* client.query<{ slug: string }>(
        "SELECT slug FROM organizations WHERE id = $1",
        [orgId],
      );
      const orgSlug = orgResult.rows[0]?.slug ?? null;
      yield* client.query("DELETE FROM organizations WHERE id = $1", [orgId]);
      yield* client.query(
        `INSERT INTO deletion_receipts (scope, org_id, oauth_revoked_count, oauth_failed_count, media_deleted_count)
         SELECT 'workspace', $2, oauth_revoked_count, oauth_failed_count, media_deleted_count
         FROM workspace_deletion_jobs WHERE id = $1`,
        [job.id, orgId],
      );
      if (orgSlug !== null && orgSlug === personalSlugFor(job.requested_by_user_id)) {
        const remaining = yield* client.query<{ count: number }>(
          "SELECT COUNT(*)::int AS count FROM org_members WHERE user_id = $1",
          [job.requested_by_user_id],
        );
        if ((remaining.rows[0]?.count ?? 0) === 0) {
          yield* deleteUserRows(client, job.requested_by_user_id);
          yield* client.query(
            `INSERT INTO deletion_receipts (scope, org_id, oauth_revoked_count, oauth_failed_count, media_deleted_count)
             SELECT 'account', $2, oauth_revoked_count, oauth_failed_count, media_deleted_count
             FROM workspace_deletion_jobs WHERE id = $1`,
            [job.id, orgId],
          );
        }
      }
      yield* client.query(
        `UPDATE workspace_deletion_jobs
         SET database_deleted_at = now(), status = 'completed', lease_expires_at = NULL,
             last_error_code = NULL, updated_at = now()
         WHERE id = $1`,
        [job.id],
      );
    }),
  ).pipe(
    Effect.catchTag("DatabaseError", () =>
      Effect.fail(new DeletionStepFailure("database_delete_failed")),
    ),
  );
}

interface AccountOrgRow extends Record<string, unknown> {
  id: string;
  member_count: number;
  slug: string;
}

function executeAccountDeletion(
  job: DeletionJobRow,
  env: ApiWorkerEnv,
  dependencies: RunnerDependencies,
): Effect.Effect<
  void,
  DeletionStepFailure | DatabaseError,
  Database | ProviderService | StorageService
> {
  return Effect.gen(function* () {
    const userId = job.requested_by_user_id;
    const orgs = yield* withSystemTransactionEffect((client) =>
      client.query<AccountOrgRow>(
        `SELECT o.id, o.slug,
                (SELECT COUNT(*)::int FROM org_members m WHERE m.org_id = o.id) AS member_count
         FROM org_members om
         JOIN organizations o ON o.id = om.org_id
         WHERE om.user_id = $1
         ORDER BY o.created_at ASC, o.id ASC`,
        [userId],
      ),
    );
    for (const org of orgs.rows) {
      const deleteOrg = org.slug === personalSlugFor(userId) || org.member_count <= 1;
      if (deleteOrg) {
        yield* teardownWorkspaceExternals(job.id, org.id, env, dependencies, job.attempt_count);
        yield* withSystemTransactionEffect((client) =>
          client.query("DELETE FROM organizations WHERE id = $1", [org.id]),
        );
      } else {
        yield* withSystemTransactionEffect((client) =>
          client.query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2", [
            org.id,
            userId,
          ]),
        );
      }
    }
    yield* withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        yield* client.query(
          `INSERT INTO deletion_receipts (scope, org_id, oauth_revoked_count, oauth_failed_count, media_deleted_count)
           SELECT 'account', $2, oauth_revoked_count, oauth_failed_count, media_deleted_count
           FROM workspace_deletion_jobs WHERE id = $1`,
          [job.id, job.org_id],
        );
        // A request that arrives after the last Workspace is gone provisions a new
        // personal one, which would otherwise outlive the account without members.
        yield* client.query(
          `DELETE FROM organizations o
           WHERE EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = o.id AND m.user_id = $1)
             AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = o.id AND m.user_id <> $1)`,
          [userId],
        );
        yield* deleteUserRows(client, userId);
        yield* client.query(
          `UPDATE workspace_deletion_jobs
           SET database_deleted_at = now(), status = 'completed', lease_expires_at = NULL,
               last_error_code = NULL, updated_at = now()
           WHERE id = $1`,
          [job.id],
        );
      }),
    );
  });
}

export function executeDeletionJob(
  jobId: string,
  env: ApiWorkerEnv,
  dependencies: RunnerDependencies,
): Effect.Effect<void, DatabaseError, Database | ProviderService | StorageService> {
  const run = Effect.gen(function* () {
    const claimed = yield* claimJob(jobId);
    if (!claimed) return;
    if (claimed.scope === "workspace") {
      const orgId = claimed.org_id;
      if (orgId === null) {
        return yield* Effect.fail(new DeletionStepFailure("deletion_failed"));
      }
      yield* teardownWorkspaceExternals(claimed.id, orgId, env, dependencies, claimed.attempt_count);
      yield* finalizeWorkspaceDeletion(claimed);
    } else {
      yield* executeAccountDeletion(claimed, env, dependencies);
    }
  });
  return run.pipe(
    Effect.catch((cause) =>
      markJobFailed(jobId, cause instanceof DeletionStepFailure ? cause.code : "deletion_failed"),
    ),
  );
}

