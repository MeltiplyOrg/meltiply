import type { AccessClaims } from "@meltiply/auth";
import type { EffectTransactionClient } from "@meltiply/database";
import { loadWorkspaceEntitlementOrDefault } from "@meltiply/database/entitlements";
import {
  isoDateTime,
  isoDateTimeOrNull,
  type DatabaseError,
  type WorkspaceEntitlementRecord,
} from "@meltiply/domain";
import { Effect } from "effect";

import { CoreApiError } from "./api-errors";
import type { Database } from "./bindings";
import { withSystemTransactionEffect } from "./database";
import { loadEntitlementUsageEffect, type EntitlementUsage } from "./entitlements";
import { hashIdempotencyRequestEffect } from "./idempotency";
import { appendOperatorAudit } from "./operator-audit";

export const SEARCH_TARGET_ID = "00000000-0000-4000-8000-000000000000";
const FAILED_DISTRIBUTION_LIMIT = 10;

export interface OperatorUserRow extends Record<string, unknown> {
  auth_user_id: string;
  banned: boolean;
  ban_reason: string | null;
  ban_expires: Date | string | null;
  created_at: Date | string;
  display_name: string | null;
  email: string;
  id: string;
  installation_owner: boolean;
  suspended_at: Date | string | null;
  suspension_reason: string | null;
}

interface MembershipRow extends Record<string, unknown> {
  org_id: string;
  org_name: string;
  org_slug: string;
  role: string;
  user_id: string;
}

interface ChannelRow extends Record<string, unknown> {
  connection_status: string;
  platform: string;
  platform_user_id: string;
  username: string | null;
}

interface FailedRow extends Record<string, unknown> {
  created_at: Date | string;
  failure_code: string | null;
  id: string;
  platform: string;
}

export function userStatus(row: OperatorUserRow): "active" | "banned" | "suspended" {
  if (row.banned) return "banned";
  return row.suspended_at === null ? "active" : "suspended";
}

export function entitlementSummary(record: WorkspaceEntitlementRecord) {
  return {
    limits: {
      connected_accounts: record.limits.maxConnectedAccounts,
      daily_publishes: record.limits.maxDailyPublishes,
      storage_bytes: record.limits.maxStorageBytes,
    },
    overrides: {
      connected_accounts: record.overrides.maxConnectedAccounts,
      daily_publishes: record.overrides.maxDailyPublishes,
      storage_bytes: record.overrides.maxStorageBytes,
    },
    plan_tier: record.planTier,
    publishing_frozen: record.publishingFrozen,
    status: record.status,
    subscription_status: record.subscriptionStatus,
    suspended_at: isoDateTimeOrNull(record.suspendedAt),
    suspension_reason: record.suspensionReason,
  };
}

export function usageBody(usage: EntitlementUsage) {
  return {
    connected_accounts: usage.connectedAccounts,
    daily_publishes_today: usage.dailyPublishes,
    storage_bytes: usage.storageBytes,
  };
}

function channelsEffect(client: EffectTransactionClient, orgId: string) {
  return client
    .query<ChannelRow>(
      `SELECT platform, username, platform_user_id, connection_status
       FROM platform_accounts
       WHERE org_id = $1 AND revoked_at IS NULL
       ORDER BY platform ASC, username ASC, platform_user_id ASC`,
      [orgId],
    )
    .pipe(
      Effect.map((result) =>
        result.rows.map((row) => ({
          connection_status: row.connection_status,
          handle: row.username,
          platform: row.platform,
          platform_user_id: row.platform_user_id,
        })),
      ),
    );
}

function failedEffect(client: EffectTransactionClient, orgId: string) {
  return client
    .query<FailedRow>(
      `SELECT id, platform, failure_code, created_at
       FROM distributions
       WHERE org_id = $1 AND status = 'failed'
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [orgId, FAILED_DISTRIBUTION_LIMIT],
    )
    .pipe(
      Effect.map((result) =>
        result.rows.map((row) => ({
          created_at: isoDateTime(row.created_at),
          failure_code: row.failure_code,
          id: row.id,
          platform: row.platform,
        })),
      ),
    );
}

export function workspacePartsEffect(client: EffectTransactionClient, orgId: string) {
  return Effect.gen(function* () {
    const record = yield* loadWorkspaceEntitlementOrDefault(client, orgId);
    const usage = yield* loadEntitlementUsageEffect(client, orgId);
    const channels = yield* channelsEffect(client, orgId);
    const failed = yield* failedEffect(client, orgId);
    return { channels, failed, record, usage };
  });
}

export const userColumns = `u.id, u.auth_user_id, u.email, u.display_name, u.installation_owner,
  u.suspended_at, u.suspension_reason, u.created_at,
  coalesce(au.banned, FALSE) AS banned, au."banReason" AS ban_reason, au."banExpires" AS ban_expires`;

function requireUserRow(
  row: OperatorUserRow | undefined,
): Effect.Effect<OperatorUserRow, CoreApiError> {
  return row
    ? Effect.succeed(row)
    : Effect.fail(new CoreApiError(404, "user_not_found", "The user was not found."));
}

export function membershipsEffect(client: EffectTransactionClient, userIds: string[]) {
  return client
    .query<MembershipRow>(
      `SELECT om.user_id, om.role, o.id AS org_id, o.name AS org_name, o.slug AS org_slug
       FROM org_members om
       JOIN organizations o ON o.id = om.org_id
       WHERE om.user_id = ANY($1::uuid[])
       ORDER BY om.created_at ASC, o.id ASC`,
      [userIds],
    )
    .pipe(
      Effect.map((result) => {
        const byUser = new Map<string, MembershipRow[]>();
        for (const row of result.rows) {
          byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
        }
        return byUser;
      }),
    );
}

function auditRead(
  client: EffectTransactionClient,
  actor: AccessClaims,
  entry: {
    action: string;
    after: unknown;
    requestHash: string;
    requestId: string;
    targetId: string;
    targetType: "search" | "user" | "workspace";
  },
) {
  return appendOperatorAudit(client, actor, {
    action: entry.action,
    after: entry.after,
    before: null,
    idempotencyKey: `read:${entry.requestId}`,
    reason:
      entry.action === "search_users" || entry.action === "search_workspaces"
        ? "operator_search"
        : "operator_inspection",
    requestHash: entry.requestHash,
    requestId: entry.requestId,
    targetId: entry.targetId,
    targetType: entry.targetType,
    targetUserId: entry.targetType === "user" ? entry.targetId : null,
    targetWorkspaceId: entry.targetType === "workspace" ? entry.targetId : null,
  });
}

export function loadOperatorUserEffect(client: EffectTransactionClient, userId: string) {
  return Effect.gen(function* () {
    const found = yield* client.query<OperatorUserRow>(
      `SELECT ${userColumns} FROM users u LEFT JOIN "user" au ON au.id = u.auth_user_id WHERE u.id = $1`,
      [userId],
    );
    return yield* requireUserRow(found.rows[0]);
  });
}

function pageOf<T>(rows: T[], query: { limit: number; offset: number }) {
  return { hasMore: rows.length > query.limit, page: rows.slice(0, query.limit) };
}

export function runOperatorRead<T>(options: {
  action: string;
  actor: AccessClaims;
  hashInput: string;
  requestId: string;
  targetId: string;
  targetType: "search" | "user" | "workspace";
  work: (
    client: EffectTransactionClient,
  ) => Effect.Effect<{ after: unknown; result: T }, CoreApiError | DatabaseError>;
}): Effect.Effect<T, CoreApiError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const requestHash = yield* hashIdempotencyRequestEffect(options.hashInput);
    return yield* withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        const { after, result } = yield* options.work(client);
        yield* auditRead(client, options.actor, {
          action: options.action,
          after,
          requestHash,
          requestId: options.requestId,
          targetId: options.targetId,
          targetType: options.targetType,
        });
        return result;
      }),
    );
  });
}

function runOperatorSearch<T>(options: {
  action: string;
  actor: AccessClaims;
  query: { limit: number; offset: number; q?: string };
  requestId: string;
  work: (
    client: EffectTransactionClient,
  ) => Effect.Effect<{ after: unknown; result: T }, CoreApiError | DatabaseError>;
}): Effect.Effect<T, CoreApiError | DatabaseError, Database> {
  return runOperatorRead({
    action: options.action,
    actor: options.actor,
    hashInput: JSON.stringify({
      action: options.action,
      limit: options.query.limit,
      offset: options.query.offset,
      q: options.query.q ?? "",
    }),
    requestId: options.requestId,
    targetId: SEARCH_TARGET_ID,
    targetType: "search",
    work: options.work,
  });
}

export function runOperatorInspect<T>(options: {
  action: string;
  actor: AccessClaims;
  requestId: string;
  targetId: string;
  targetType: "user" | "workspace";
  work: (
    client: EffectTransactionClient,
  ) => Effect.Effect<{ after: unknown; result: T }, CoreApiError | DatabaseError>;
}): Effect.Effect<T, CoreApiError | DatabaseError, Database> {
  return runOperatorRead({
    action: options.action,
    actor: options.actor,
    hashInput: JSON.stringify({ action: options.action, targetId: options.targetId }),
    requestId: options.requestId,
    targetId: options.targetId,
    targetType: options.targetType,
    work: options.work,
  });
}

export function runOperatorEntitySearch<Row extends Record<string, unknown>, T>(options: {
  action: string;
  actor: AccessClaims;
  mapPage: (
    client: EffectTransactionClient,
    page: Row[],
    hasMore: boolean,
  ) => Effect.Effect<{ after: unknown; result: T }, CoreApiError | DatabaseError>;
  query: { limit: number; offset: number; q?: string };
  requestId: string;
  sql: string;
}): Effect.Effect<T, CoreApiError | DatabaseError, Database> {
  return runOperatorSearch({
    action: options.action,
    actor: options.actor,
    query: options.query,
    requestId: options.requestId,
    work: (client) =>
      Effect.gen(function* () {
        const needle = options.query.q ?? "";
        const found = yield* client.query<Row>(options.sql, [
          needle,
          options.query.limit + 1,
          options.query.offset,
        ]);
        const { hasMore, page } = pageOf(found.rows, options.query);
        return yield* options.mapPage(client, page, hasMore);
      }),
  });
}
