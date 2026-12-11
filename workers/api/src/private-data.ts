import type { EffectTransactionClient } from "@meltiply/database";
import { isoDateTime, DatabaseError } from "@meltiply/domain";
import {
  createProviderRegistryFromEnvironment,
  createProviderServiceLive,
  type ProviderRegistry,
  type ProviderService,
} from "@meltiply/providers";
import type { StorageService } from "@meltiply/storage";
import { Effect, Layer } from "effect";
import type { Context, Hono } from "hono";

import type { ResolvedActor } from "./actor-types";
import { CoreApiError } from "./api-errors";
import { requireActor } from "./authorization";
import { runBackgroundContinuation } from "./background-continuation";
import {
  AssetBucket,
  objectStorageEnv,
  type ApiWorkerEnvironment,
} from "./bindings";
import {
  deleteCurrentAccount,
  deleteWorkspace,
  exportWorkspaceData,
  getCurrentAccountDeletion,
  getWorkspaceDeletion,
} from "./contract/private-data";
import { registerMutation, registerQuery } from "./contract/register";
import { withSystemTransactionEffect } from "./database";
import { runBackgroundEffect } from "./effect/runtime";
import { createStorageServiceLiveFromEnv } from "./effect/services/storage";
import { type ApiWorkerEnv } from "./env";
import { buildWorkspaceExport } from "./private-data-export";
import {
  accountDeletionBlocker,
  deletionJobColumns,
  executeDeletionJob,
  listAccountWorkspaces,
  type DeletionJobRow,
} from "./private-data-deletion";

export interface PrivateDataRouteDependencies {
  readonly polarFetch?: typeof fetch;
  readonly providerRegistry?: ProviderRegistry;
  readonly storageServiceLayer?:
    | Layer.Layer<StorageService, never, never>
    | ((env: ApiWorkerEnv) => Layer.Layer<StorageService, never, never>);
}

interface OrganizationScopeRow extends Record<string, unknown> {
  id: string;
  member_role: string;
  name: string;
  slug: string;
}

function deletionJobBody(row: DeletionJobRow) {
  return {
    attempt_count: row.attempt_count,
    created_at: isoDateTime(row.created_at),
    id: row.id,
    last_error_code: row.last_error_code,
    media_deleted_count: row.media_deleted_count,
    media_objects_total: row.media_objects_total,
    oauth_accounts_total: row.oauth_accounts_total,
    oauth_failed_count: row.oauth_failed_count,
    oauth_revoked_count: row.oauth_revoked_count,
    scope: row.scope,
    status: row.status,
    steps: {
      database_deleted: row.database_deleted_at !== null,
      media_purged: row.media_purged_at !== null,
      oauth_revoked: row.oauth_revoked_at !== null,
      polar_revoked: row.polar_revoked_at !== null,
    },
    updated_at: isoDateTime(row.updated_at),
    workspace_id: row.org_id,
  };
}

function requireAdminMembership(
  client: EffectTransactionClient,
  actor: ResolvedActor,
  workspaceId: string,
): Effect.Effect<OrganizationScopeRow, CoreApiError | DatabaseError> {
  return client
    .query<OrganizationScopeRow>(
      `SELECT o.id, o.name, o.slug, om.role AS member_role
       FROM organizations o
       JOIN org_members om ON om.org_id = o.id AND om.user_id = $2
       WHERE o.id = $1`,
      [workspaceId, actor.userId],
    )
    .pipe(
      Effect.flatMap((result) => {
        const row = result.rows[0];
        if (!row) {
          return Effect.fail(
            new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
          );
        }
        if (row.member_role !== "admin" && !actor.isInstallationOwner) {
          return Effect.fail(
            new CoreApiError(
              403,
              "workspace_admin_required",
              "The workspace admin role is required.",
            ),
          );
        }
        return Effect.succeed(row);
      }),
    );
}

function latestJob(
  client: EffectTransactionClient,
  whereClause: string,
  values: readonly unknown[],
): Effect.Effect<DeletionJobRow | null, DatabaseError> {
  return client
    .query<DeletionJobRow>(
      `SELECT ${deletionJobColumns} FROM workspace_deletion_jobs
       WHERE ${whereClause}
       ORDER BY created_at DESC LIMIT 1`,
      [...values],
    )
    .pipe(Effect.map((result) => result.rows[0] ?? null));
}

function resumeFailedJob(
  client: EffectTransactionClient,
  job: DeletionJobRow,
): Effect.Effect<DeletionJobRow, DatabaseError> {
  if (job.status !== "failed") return Effect.succeed(job);
  return client
    .query<DeletionJobRow>(
      `UPDATE workspace_deletion_jobs
       SET status = 'pending', last_error_code = NULL, updated_at = now()
       WHERE id = $1 RETURNING ${deletionJobColumns}`,
      [job.id],
    )
    .pipe(Effect.map((result) => result.rows[0] ?? job));
}

function deletedJobMissing(): Effect.Effect<never, DatabaseError> {
  return Effect.fail(new DatabaseError({ message: "The deletion job could not be created." }));
}

function loadOrCreateWorkspaceJob(
  client: EffectTransactionClient,
  workspaceId: string,
  requestedBy: string,
): Effect.Effect<DeletionJobRow, DatabaseError> {
  return Effect.gen(function* () {
    const inserted = yield* client.query<DeletionJobRow>(
      `INSERT INTO workspace_deletion_jobs (scope, org_id, requested_by_user_id)
       VALUES ('workspace', $1, $2)
       ON CONFLICT (org_id) WHERE scope = 'workspace' AND status IN ('pending', 'running', 'failed')
       DO NOTHING
       RETURNING ${deletionJobColumns}`,
      [workspaceId, requestedBy],
    );
    const existing =
      inserted.rows[0] ??
      (yield* latestJob(
        client,
        "org_id = $1 AND scope = 'workspace' AND status IN ('pending', 'running', 'failed')",
        [workspaceId],
      ));
    if (!existing) return yield* deletedJobMissing();
    return yield* resumeFailedJob(client, existing);
  });
}

function loadOrCreateAccountJob(
  client: EffectTransactionClient,
  actor: ResolvedActor,
): Effect.Effect<DeletionJobRow, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    const ownerResult = yield* client.query<{ installation_owner: boolean }>(
      "SELECT installation_owner FROM users WHERE id = $1",
      [actor.userId],
    );
    if (actor.isInstallationOwner || ownerResult.rows[0]?.installation_owner === true) {
      return yield* Effect.fail(
        new CoreApiError(
          409,
          "installation_owner_account",
          "Transfer installation ownership before deleting the account.",
        ),
      );
    }
    const workspaces = yield* listAccountWorkspaces(client, actor.userId);
    const blocker = accountDeletionBlocker(workspaces, actor.userId);
    if (blocker) {
      return yield* Effect.fail(new CoreApiError(409, blocker.code, blocker.message));
    }
    const inserted = yield* client.query<DeletionJobRow>(
      `INSERT INTO workspace_deletion_jobs (scope, org_id, requested_by_user_id)
       VALUES ('account', $1, $2)
       ON CONFLICT (requested_by_user_id) WHERE scope = 'account' AND status IN ('pending', 'running', 'failed')
       DO NOTHING
       RETURNING ${deletionJobColumns}`,
      [actor.workspace.id, actor.userId],
    );
    const existing =
      inserted.rows[0] ??
      (yield* latestJob(
        client,
        "requested_by_user_id = $1 AND scope = 'account' AND status IN ('pending', 'running', 'failed')",
        [actor.userId],
      ));
    if (!existing) return yield* deletedJobMissing();
    return yield* resumeFailedJob(client, existing);
  });
}

interface PrivateDataRouteContext {
  readonly routeLayer: (
    env: ApiWorkerEnv,
  ) => Layer.Layer<ProviderService | StorageService, never, AssetBucket>;
  readonly scheduleDeletion: (c: Context<ApiWorkerEnvironment>, jobId: string) => void;
}

function registerExportRoute(app: Hono<ApiWorkerEnvironment>): void {
  registerQuery(app, exportWorkspaceData, (c, { workspaceId }) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      return yield* withSystemTransactionEffect((client) =>
        Effect.gen(function* () {
          yield* requireAdminMembership(client, actor, workspaceId);
          return yield* buildWorkspaceExport(client, workspaceId);
        }),
      );
    }),
  );
}

function registerWorkspaceDeletionRoutes(
  app: Hono<ApiWorkerEnvironment>,
  context: PrivateDataRouteContext,
): void {
  registerMutation(
    app,
    deleteWorkspace,
    (c, { body, params: { workspaceId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const job = yield* withSystemTransactionEffect((client) =>
          Effect.gen(function* () {
            const org = yield* requireAdminMembership(client, actor, workspaceId);
            if (body.confirmation !== org.slug) {
              return yield* Effect.fail(
                new CoreApiError(
                  400,
                  "deletion_confirmation_invalid",
                  "Type the workspace slug to confirm deletion.",
                ),
              );
            }
            return yield* loadOrCreateWorkspaceJob(client, workspaceId, actor.userId);
          }),
        );
        context.scheduleDeletion(c, job.id);
        return { replayed: false, value: deletionJobBody(job) };
      }),
    context.routeLayer,
  );
  registerQuery(app, getWorkspaceDeletion, (c, { workspaceId }) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const job = yield* withSystemTransactionEffect((client) =>
        Effect.gen(function* () {
          const result = yield* client.query<DeletionJobRow>(
            `SELECT ${deletionJobColumns} FROM workspace_deletion_jobs
             WHERE org_id = $1 AND scope = 'workspace'
             ORDER BY created_at DESC LIMIT 1`,
            [workspaceId],
          );
          const latest = result.rows[0];
          if (!latest) {
            return yield* Effect.fail(
              new CoreApiError(404, "deletion_not_found", "No deletion job exists."),
            );
          }
          if (latest.requested_by_user_id !== actor.userId) {
            yield* requireAdminMembership(client, actor, workspaceId);
          }
          return latest;
        }),
      );
      // The worker that ran this job was cut off, so pick it up again.
      if (job.stalled) context.scheduleDeletion(c, job.id);
      return deletionJobBody(job);
    }),
  );
}

function registerAccountDeletionRoutes(
  app: Hono<ApiWorkerEnvironment>,
  context: PrivateDataRouteContext,
): void {
  registerMutation(
    app,
    deleteCurrentAccount,
    (c) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const job = yield* withSystemTransactionEffect((client) =>
          loadOrCreateAccountJob(client, actor),
        );
        context.scheduleDeletion(c, job.id);
        return { replayed: false, value: deletionJobBody(job) };
      }),
    context.routeLayer,
  );
  registerQuery(app, getCurrentAccountDeletion, (c) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const job = yield* withSystemTransactionEffect((client) =>
        latestJob(client, "requested_by_user_id = $1 AND scope = 'account'", [
          actor.userId,
        ]),
      );
      if (!job) {
        return yield* Effect.fail(
          new CoreApiError(404, "deletion_not_found", "No deletion job exists."),
        );
      }
      if (job.stalled) context.scheduleDeletion(c, job.id);
      return deletionJobBody(job);
    }),
  );
}

export function registerPrivateDataRoutes(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: PrivateDataRouteDependencies = {},
): void {
  let providerRegistry = dependencies.providerRegistry;
  const registryFor = (env: ApiWorkerEnv): ProviderRegistry => {
    providerRegistry ??= createProviderRegistryFromEnvironment(env);
    return providerRegistry;
  };
  const storageLayerFor = (
    env: ApiWorkerEnv,
  ): Layer.Layer<StorageService, never, AssetBucket> => {
    const candidate = dependencies.storageServiceLayer;
    if (!candidate) {
      return Layer.unwrap(
        Effect.map(AssetBucket, (assets) =>
          createStorageServiceLiveFromEnv(objectStorageEnv(env, assets)),
        ),
      );
    }
    return candidate instanceof Function ? candidate(env) : candidate;
  };
  const routeLayer = (env: ApiWorkerEnv) =>
    Layer.mergeAll(createProviderServiceLive(registryFor(env)), storageLayerFor(env));
  const scheduleDeletion = (c: Context<ApiWorkerEnvironment>, jobId: string): void => {
    runBackgroundContinuation(c, {
      errorCode: "workspace_deletion_failed",
      errorRetryClass: "platform_retry",
      event: "workspace_deletion",
      perform: () =>
        runBackgroundEffect(
          c,
          executeDeletionJob(jobId, c.env, {
            polarFetch: dependencies.polarFetch ?? fetch,
            registry: registryFor(c.env),
          }),
          routeLayer(c.env),
        ),
    });
  };
  const context: PrivateDataRouteContext = { routeLayer, scheduleDeletion };
  registerExportRoute(app);
  registerWorkspaceDeletionRoutes(app, context);
  registerAccountDeletionRoutes(app, context);
}
