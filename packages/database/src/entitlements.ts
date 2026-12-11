import {
  defaultWorkspaceEntitlementRecord,
  type DatabaseError,
  type WorkspaceEntitlementRecord,
  type WorkspacePlanTier,
  type WorkspaceEntitlementStatus,
  type WorkspaceSubscriptionStatus,
} from "@meltiply/domain";
import { Effect } from "effect";

import type { EffectTransactionClient } from "./index";
import { executeTypedQuery, typedSql, type TableRow } from "./typed-sql";

type EntitlementRow = TableRow<"workspace_entitlements">;

const planTierSet: ReadonlySet<string> = new Set([
  "enterprise",
  "free",
  "pro",
  "team",
  "trial",
] satisfies readonly WorkspacePlanTier[]);
const subscriptionStatusSet: ReadonlySet<string> = new Set([
  "active",
  "canceled",
  "none",
  "past_due",
  "paused",
  "trialing",
] satisfies readonly WorkspaceSubscriptionStatus[]);
const entitlementStatusSet: ReadonlySet<string> = new Set([
  "active",
  "suspended",
] satisfies readonly WorkspaceEntitlementStatus[]);

function isPlanTier(value: string): value is WorkspacePlanTier {
  return planTierSet.has(value);
}

function isSubscriptionStatus(value: string): value is WorkspaceSubscriptionStatus {
  return subscriptionStatusSet.has(value);
}

function isEntitlementStatus(value: string): value is WorkspaceEntitlementStatus {
  return entitlementStatusSet.has(value);
}

// The migration CHECK constraints narrow these columns; anything else is
// schema drift and must surface loudly instead of being silently reinterpreted.
function schemaDrift(column: string, value: string): never {
  throw new TypeError(`Unknown workspace_entitlements.${column} value: ${value}`);
}

export function mapWorkspaceEntitlementRow(row: EntitlementRow): WorkspaceEntitlementRecord {
  return {
    billing: {
      cancelAtPeriodEnd: row.polar_cancel_at_period_end,
      currentPeriodEnd: row.polar_current_period_end,
      currentPeriodStart: row.polar_current_period_start,
      customerId: row.polar_customer_id,
      lastEventAt: row.polar_last_event_at,
      subscriptionId: row.polar_subscription_id,
    },
    limits: {
      maxConnectedAccounts: row.max_connected_accounts,
      maxDailyPublishes: row.max_daily_publishes,
      maxStorageBytes: Number(row.max_storage_bytes),
    },
    overrides: {
      maxConnectedAccounts: row.override_connected_accounts,
      maxDailyPublishes: row.override_daily_publishes,
      maxStorageBytes:
        row.override_storage_bytes === null ? null : Number(row.override_storage_bytes),
    },
    planTier: isPlanTier(row.plan_tier) ? row.plan_tier : schemaDrift("plan_tier", row.plan_tier),
    publishingFrozen: row.publishing_frozen,
    status: isEntitlementStatus(row.status) ? row.status : schemaDrift("status", row.status),
    subscriptionStatus: isSubscriptionStatus(row.subscription_status)
      ? row.subscription_status
      : schemaDrift("subscription_status", row.subscription_status),
    suspendedAt: row.suspended_at,
    suspensionReason: row.suspension_reason,
  };
}

export function loadWorkspaceEntitlement(
  client: EffectTransactionClient,
  organizationId: string,
): Effect.Effect<WorkspaceEntitlementRecord | null, DatabaseError> {
  return executeTypedQuery(
    client,
    typedSql
      .selectFrom("workspace_entitlements")
      .selectAll()
      .where("org_id", "=", organizationId)
      .limit(1),
  ).pipe(
    Effect.map((rows) => {
      const row = rows[0];
      return row ? mapWorkspaceEntitlementRow(row) : null;
    }),
  );
}

// Missing row (workspace created outside provisioning, or a tenant read before
// backfill): fall back to the tight cloud defaults rather than unlimited.
export function loadWorkspaceEntitlementOrDefault(
  client: EffectTransactionClient,
  organizationId: string,
): Effect.Effect<WorkspaceEntitlementRecord, DatabaseError> {
  return loadWorkspaceEntitlement(client, organizationId).pipe(
    Effect.map((record) => record ?? defaultWorkspaceEntitlementRecord()),
  );
}

export function ensureWorkspaceEntitlement(
  client: EffectTransactionClient,
  organizationId: string,
): Effect.Effect<void, DatabaseError> {
  return executeTypedQuery(
    client,
    typedSql
      .insertInto("workspace_entitlements")
      .values({ org_id: organizationId })
      .onConflict((conflict) => conflict.column("org_id").doNothing())
      .returning("org_id"),
  ).pipe(Effect.asVoid);
}
