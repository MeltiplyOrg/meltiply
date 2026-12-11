import { loadWorkspaceEntitlementOrDefault } from "@meltiply/database/entitlements";
import type { EffectTransactionClient } from "@meltiply/database";
import {
  effectiveEntitlementLimits,
  entitlementPublishBlock,
  type DatabaseError,
  type WorkspaceEntitlementRecord,
} from "@meltiply/domain";
import { Effect } from "effect";

import { CoreApiError } from "./api-errors";
import { deploymentSettings, type DeploymentSettingsEnv } from "./env";

export type EntitlementGate = "mutation" | "publishing";

function utcDayStart(instant: Date = new Date()): Date {
  return new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()));
}

export function secondsUntilUtcMidnight(instant: Date = new Date()): number {
  const next = utcDayStart(instant).getTime() + 86_400_000;
  return Math.max(1, Math.ceil((next - instant.getTime()) / 1000));
}

export function entitlementGateError(
  record: WorkspaceEntitlementRecord,
  gate: EntitlementGate,
): CoreApiError | null {
  const block = entitlementPublishBlock(record);
  if (block === "workspace_suspended") {
    return new CoreApiError(403, "workspace_suspended", "This workspace is suspended.", undefined, [
      {
        code: "workspace_suspended",
        message: record.suspensionReason ?? "This workspace is suspended.",
      },
    ]);
  }
  if (gate === "publishing" && block === "publishing_frozen") {
    return new CoreApiError(
      403,
      "publishing_frozen",
      "Publishing is frozen for this workspace.",
      undefined,
      [{ code: "publishing_frozen", message: "Publishing is frozen for this workspace." }],
    );
  }
  return null;
}

export function connectedAccountLimitError(
  record: WorkspaceEntitlementRecord,
  currentConnected: number,
): CoreApiError | null {
  const gateError = entitlementGateError(record, "mutation");
  if (gateError) return gateError;
  const limit = effectiveEntitlementLimits(record).maxConnectedAccounts;
  if (currentConnected < limit) return null;
  return new CoreApiError(
    403,
    "connected_account_limit_reached",
    `Connected account limit reached (${currentConnected}/${limit}). Disconnect an account before connecting another.`,
    undefined,
    [
      {
        actual: currentConnected,
        code: "connected_account_limit_reached",
        limit,
        message: `This workspace can connect at most ${limit} accounts on its current plan.`,
      },
    ],
  );
}

export function storageLimitError(
  record: WorkspaceEntitlementRecord,
  projectedBytes: number,
): CoreApiError | null {
  const gateError = entitlementGateError(record, "mutation");
  if (gateError) return gateError;
  const limit = effectiveEntitlementLimits(record).maxStorageBytes;
  if (projectedBytes <= limit) return null;
  return new CoreApiError(
    403,
    "storage_limit_reached",
    "This upload would exceed the workspace storage limit. Remove media or upgrade your plan.",
    undefined,
    [
      {
        actual: projectedBytes,
        code: "storage_limit_reached",
        limit,
        message: `Storage is limited to ${limit} bytes on the current plan.`,
      },
    ],
  );
}

export function dailyPublishLimitError(
  record: WorkspaceEntitlementRecord,
  alreadyToday: number,
  additional: number,
  instant: Date = new Date(),
): CoreApiError | null {
  const gateError = entitlementGateError(record, "publishing");
  if (gateError) return gateError;
  const limit = effectiveEntitlementLimits(record).maxDailyPublishes;
  const attempted = alreadyToday + additional;
  if (attempted <= limit) return null;
  return new CoreApiError(
    429,
    "daily_publish_limit_reached",
    `Daily publish limit reached (${alreadyToday}/${limit}). Try again tomorrow.`,
    secondsUntilUtcMidnight(instant),
    [
      {
        actual: attempted,
        code: "daily_publish_limit_reached",
        limit,
        message: `This workspace can publish at most ${limit} times per day on the current plan.`,
      },
    ],
  );
}

function loadRecord(
  client: EffectTransactionClient,
  env: DeploymentSettingsEnv,
  organizationId: string,
): Effect.Effect<WorkspaceEntitlementRecord | null, DatabaseError> {
  // Quotas are off unless the deployment settings enforce entitlements
  // (cloud default): skip the lookup entirely so no entitlement row (or
  // limit) can ever block a workspace where quotas are disabled.
  if (!deploymentSettings(env).entitlementsEnforced) return Effect.succeed(null);
  return loadWorkspaceEntitlementOrDefault(client, organizationId);
}

export function requireEntitlementAccessEffect(
  client: EffectTransactionClient,
  env: DeploymentSettingsEnv,
  organizationId: string,
  gate: EntitlementGate,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return loadRecord(client, env, organizationId).pipe(
    Effect.flatMap((record) => {
      if (!record) return Effect.void;
      const error = entitlementGateError(record, gate);
      return error ? Effect.fail(error) : Effect.void;
    }),
  );
}

export function requireStorageCapacityEffect(
  client: EffectTransactionClient,
  env: DeploymentSettingsEnv,
  organizationId: string,
  projectedBytes: number,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return loadRecord(client, env, organizationId).pipe(
    Effect.flatMap((record) => {
      if (!record) return Effect.void;
      const error = storageLimitError(record, projectedBytes);
      return error ? Effect.fail(error) : Effect.void;
    }),
  );
}

function countPublishesTodayEffect(
  client: EffectTransactionClient,
  organizationId: string,
  instant: Date = new Date(),
  excludeDistributionId?: string,
): Effect.Effect<number, DatabaseError> {
  // "Today" counts rows created today plus rows created earlier but touched
  // today in a publish-attempted state (a cross-day retry re-queues the same
  // row with its old created_at; its updated_at is what places it in today's
  // publish budget). Rows merely touched today while scheduled or cancelled
  // never attempted a publish today and do not count. A row matches at most
  // once, so same-day create-then-fail rows count once.
  return client
    .query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM distributions
       WHERE org_id = $1 AND (created_at >= $2 OR (updated_at >= $2 AND status IN (
              'queued', 'processing', 'awaiting_provider', 'delivered',
              'published', 'failed', 'needs_reconciliation')))
         AND ($3::uuid IS NULL OR id <> $3)`,
      [organizationId, utcDayStart(instant), excludeDistributionId ?? null],
    )
    .pipe(Effect.map((result) => Number(result.rows[0]?.count ?? 0)));
}

export function requireDailyPublishCapacityEffect(
  client: EffectTransactionClient,
  env: DeploymentSettingsEnv,
  organizationId: string,
  additional: number,
  instant: Date = new Date(),
  excludeDistributionId?: string,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return loadRecord(client, env, organizationId).pipe(
    Effect.flatMap((record) => {
      if (!record) return Effect.void;
      return countPublishesTodayEffect(client, organizationId, instant, excludeDistributionId).pipe(
        Effect.flatMap((alreadyToday) => {
          const error = dailyPublishLimitError(record, alreadyToday, additional, instant);
          return error ? Effect.fail(error) : Effect.void;
        }),
      );
    }),
  );
}

export interface EntitlementUsage {
  readonly connectedAccounts: number;
  readonly dailyPublishes: number;
  readonly storageBytes: number;
}

export function loadEntitlementUsageEffect(
  client: EffectTransactionClient,
  organizationId: string,
  instant: Date = new Date(),
): Effect.Effect<EntitlementUsage, DatabaseError> {
  return Effect.gen(function* () {
    const [connected, daily, storage] = yield* Effect.all([
      client
        .query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM platform_accounts
           WHERE org_id = $1 AND revoked_at IS NULL`,
          [organizationId],
        )
        .pipe(Effect.map((result) => Number(result.rows[0]?.count ?? 0))),
      countPublishesTodayEffect(client, organizationId, instant),
      client
        .query<{ storage_bytes: string }>(
          `SELECT (
             COALESCE(SUM(GREATEST(COALESCE(object.bytes, 0), COALESCE(object.reserved_bytes, 0))), 0)
             + COALESCE((
                 SELECT SUM(reservation.bytes)
                 FROM asset_quota_reservations AS reservation
                 WHERE reservation.org_id = $1 AND reservation.state = 'reserved'
               ), 0)
           )::text AS storage_bytes
           FROM asset_objects AS object
           WHERE object.org_id = $1 AND object.status <> 'deleted'`,
          [organizationId],
        )
        .pipe(Effect.map((result) => Number(result.rows[0]?.storage_bytes ?? 0))),
    ]);
    return {
      connectedAccounts: connected,
      dailyPublishes: daily,
      storageBytes: storage,
    };
  });
}
