import type { AccessClaims } from "@meltiply/auth";
import { loadWorkspaceEntitlementOrDefault } from "@meltiply/database/entitlements";
import { isoDateTime, isoDateTimeOrNull, type DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";
import { z } from "zod";

import { CoreApiError } from "./api-errors";
import { sha256Hex } from "./crypto";
import type { OperatorJsonValue } from "./operator-audit";
import { normalizeWorkspaceRole } from "./authorization";
import type { Database } from "./bindings";
import type { OperatorAuditListResponseBody } from "./contract/operator-audit";
import type {
  OperatorUserDetail,
  OperatorUserSearchResponse,
  OperatorWorkspaceDetail,
  OperatorWorkspaceSearchResponse,
} from "./contract/operator-management";
import {
  entitlementSummary,
  loadOperatorUserEffect,
  membershipsEffect,
  runOperatorEntitySearch,
  runOperatorInspect,
  runOperatorRead,
  SEARCH_TARGET_ID,
  usageBody,
  userColumns,
  userStatus,
  workspacePartsEffect,
  type OperatorUserRow,
} from "./operator-data";

type OperatorUserDetailBody = z.output<typeof OperatorUserDetail>;
type OperatorUserSearchResponseBody = z.output<typeof OperatorUserSearchResponse>;
type OperatorWorkspaceDetailBody = z.output<typeof OperatorWorkspaceDetail>;
type OperatorWorkspaceSearchResponseBody = z.output<typeof OperatorWorkspaceSearchResponse>;

export interface OperatorSearchService {
  listAudit(
    actor: AccessClaims,
    query: {
      action?: string;
      limit: number;
      offset: number;
      userId?: string;
      workspaceId?: string;
    },
    requestId: string,
  ): Effect.Effect<OperatorAuditListResponseBody, CoreApiError | DatabaseError, Database>;
  inspectUser(
    actor: AccessClaims,
    userId: string,
    requestId: string,
  ): Effect.Effect<OperatorUserDetailBody, CoreApiError | DatabaseError, Database>;
  inspectWorkspace(
    actor: AccessClaims,
    workspaceId: string,
    requestId: string,
  ): Effect.Effect<OperatorWorkspaceDetailBody, CoreApiError | DatabaseError, Database>;
  searchUsers(
    actor: AccessClaims,
    query: { limit: number; offset: number; q?: string },
    requestId: string,
  ): Effect.Effect<OperatorUserSearchResponseBody, CoreApiError | DatabaseError, Database>;
  searchWorkspaces(
    actor: AccessClaims,
    query: { limit: number; offset: number; q?: string },
    requestId: string,
  ): Effect.Effect<OperatorWorkspaceSearchResponseBody, CoreApiError | DatabaseError, Database>;
}

function searchUsers(
  actor: AccessClaims,
  query: { limit: number; offset: number; q?: string },
  requestId: string,
) {
  return runOperatorEntitySearch<OperatorUserRow, OperatorUserSearchResponseBody>({
    action: "search_users",
    actor,
    mapPage: (client, page, hasMore) =>
      Effect.gen(function* () {
        const memberships = yield* membershipsEffect(
          client,
          page.map((row) => row.id),
        );
        const users = page.map((row) => ({
          auth_user_id: row.auth_user_id,
          created_at: isoDateTime(row.created_at),
          display_name: row.display_name,
          email: row.email,
          id: row.id,
          is_installation_owner: row.installation_owner,
          status: userStatus(row),
          workspaces: (memberships.get(row.id) ?? []).map((m) => ({
            id: m.org_id,
            name: m.org_name,
            role: normalizeWorkspaceRole(m.role),
            slug: m.org_slug,
          })),
        }));
        const qHash = yield* Effect.promise(() => sha256Hex(query.q ?? ""));
        return {
          after: { count: users.length, q_hash: qHash },
          result: { has_more: hasMore, limit: query.limit, offset: query.offset, users },
        };
      }),
    query,
    requestId,
    sql: `SELECT ${userColumns}
           FROM users u
           LEFT JOIN "user" au ON au.id = u.auth_user_id
           WHERE $1 = '' OR position(lower($1) in lower(u.email)) > 0
              OR position(lower($1) in lower(coalesce(u.display_name, ''))) > 0
              OR u.auth_user_id = $1 OR u.id::text = $1
              OR EXISTS (
                SELECT 1 FROM org_members om
                JOIN platform_accounts pa ON pa.org_id = om.org_id
                WHERE om.user_id = u.id AND pa.revoked_at IS NULL
                  AND (position(lower($1) in lower(coalesce(pa.username, ''))) > 0
                       OR pa.platform_user_id = $1)
              )
           ORDER BY u.created_at ASC, u.id ASC
           LIMIT $2 OFFSET $3`,
  });
}

function inspectUser(actor: AccessClaims, userId: string, requestId: string) {
  return runOperatorInspect({
    action: "inspect_user",
    actor,
    requestId,
    targetId: userId,
    targetType: "user",
    work: (client) =>
      Effect.gen(function* () {
        const user = yield* loadOperatorUserEffect(client, userId);
        const memberships = yield* membershipsEffect(client, [user.id]);
        const workspaces = [];
        for (const m of memberships.get(user.id) ?? []) {
          const parts = yield* workspacePartsEffect(client, m.org_id);
          workspaces.push({
            connected_channels: parts.channels,
            id: m.org_id,
            name: m.org_name,
            plan_tier: parts.record.planTier,
            publishing_frozen: parts.record.publishingFrozen,
            recent_failed_distributions: parts.failed,
            role: normalizeWorkspaceRole(m.role),
            slug: m.org_slug,
            status: parts.record.status,
            usage: usageBody(parts.usage),
          });
        }
        return {
          after: { user_id: user.id, workspace_count: workspaces.length },
          result: {
            auth_user_id: user.auth_user_id,
            ban_expires: isoDateTimeOrNull(user.ban_expires),
            banned_reason: user.ban_reason,
            created_at: isoDateTime(user.created_at),
            display_name: user.display_name,
            email: user.email,
            id: user.id,
            is_installation_owner: user.installation_owner,
            status: userStatus(user),
            suspension_reason: user.suspension_reason,
            workspaces,
          },
        };
      }),
  });
}

interface WorkspaceSearchRow extends Record<string, unknown> {
  created_at: Date | string;
  id: string;
  member_count: string;
  name: string;
  slug: string;
}

function searchWorkspaces(
  actor: AccessClaims,
  query: { limit: number; offset: number; q?: string },
  requestId: string,
) {
  return runOperatorEntitySearch<WorkspaceSearchRow, OperatorWorkspaceSearchResponseBody>({
    action: "search_workspaces",
    actor,
    mapPage: (client, page, hasMore) =>
      Effect.gen(function* () {
        const workspaces = [];
        for (const row of page) {
          const record = yield* loadWorkspaceEntitlementOrDefault(client, row.id);
          workspaces.push({
            created_at: isoDateTime(row.created_at),
            id: row.id,
            member_count: Number(row.member_count),
            name: row.name,
            plan_tier: record.planTier,
            slug: row.slug,
            status: record.status,
          });
        }
        const qHash = yield* Effect.promise(() => sha256Hex(query.q ?? ""));
        return {
          after: { count: workspaces.length, q_hash: qHash },
          result: { has_more: hasMore, limit: query.limit, offset: query.offset, workspaces },
        };
      }),
    query,
    requestId,
    sql: `SELECT o.id, o.name, o.slug, o.created_at,
                  (SELECT count(*)::text FROM org_members om WHERE om.org_id = o.id) AS member_count
           FROM organizations o
           WHERE $1 = '' OR position(lower($1) in lower(o.name)) > 0
              OR position(lower($1) in lower(o.slug)) > 0
              OR o.id::text = $1
              OR EXISTS (SELECT 1 FROM org_members om JOIN users u ON u.id = om.user_id
                         WHERE om.org_id = o.id AND position(lower($1) in lower(u.email)) > 0)
              OR EXISTS (SELECT 1 FROM platform_accounts pa
                         WHERE pa.org_id = o.id AND pa.revoked_at IS NULL
                           AND (position(lower($1) in lower(coalesce(pa.username, ''))) > 0
                                OR pa.platform_user_id = $1))
           ORDER BY o.created_at ASC, o.id ASC
           LIMIT $2 OFFSET $3`,
  });
}

function inspectWorkspace(actor: AccessClaims, workspaceId: string, requestId: string) {
  return runOperatorInspect({
    action: "inspect_workspace",
    actor,
    requestId,
    targetId: workspaceId,
    targetType: "workspace",
    work: (client) =>
      Effect.gen(function* () {
        const found = yield* client.query<{
          created_at: Date | string;
          id: string;
          name: string;
          slug: string;
          updated_at: Date | string;
        }>("SELECT id, name, slug, created_at, updated_at FROM organizations WHERE id = $1", [
          workspaceId,
        ]);
        const org = found.rows[0];
        if (!org) {
          return yield* Effect.fail(
            new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
          );
        }
        const parts = yield* workspacePartsEffect(client, org.id);
        const members = yield* client.query<{
          display_name: string | null;
          email: string;
          installation_owner: boolean;
          role: string;
          suspended_at: Date | string | null;
          user_id: string;
        }>(
          `SELECT om.user_id, u.email, u.display_name, u.suspended_at, u.installation_owner, om.role
           FROM org_members om JOIN users u ON u.id = om.user_id
           WHERE om.org_id = $1
           ORDER BY om.created_at ASC, om.user_id ASC`,
          [org.id],
        );
        return {
          after: { member_count: members.rows.length, workspace_id: org.id },
          result: {
            connected_channels: parts.channels,
            created_at: isoDateTime(org.created_at),
            entitlements: entitlementSummary(parts.record),
            id: org.id,
            members: members.rows.map((m) => ({
              display_name: m.display_name,
              email: m.email,
              is_installation_owner: m.installation_owner,
              role: normalizeWorkspaceRole(m.role),
              status: m.suspended_at === null ? ("active" as const) : ("suspended" as const),
              user_id: m.user_id,
            })),
            name: org.name,
            recent_failed_distributions: parts.failed,
            slug: org.slug,
            updated_at: isoDateTime(org.updated_at),
            usage: usageBody(parts.usage),
          },
        };
      }),
  });
}

const auditState = z.object({}).loose();

type AuditState = z.output<typeof auditState>;

function scrubAuditStateValue(value: OperatorJsonValue | null): AuditState | null {
  if (value === null) return null;
  const parsed = z.record(z.string(), z.unknown()).safeParse(value);
  if (!parsed.success) return auditState.parse({});
  const { q: _query, ...rest } = parsed.data;
  return auditState.parse(rest);
}

function scrubAfterState(value: OperatorJsonValue): AuditState {
  return scrubAuditStateValue(value) ?? auditState.parse({});
}

interface OperatorAuditRow extends Record<string, unknown> {
  action: string;
  actor_email: string;
  actor_subject: string;
  after_state: OperatorJsonValue;
  before_state: OperatorJsonValue | null;
  created_at: Date | string;
  id: string;
  reason: string;
  request_id: string;
  target_id: string;
  target_type: string;
  target_user_id: string | null;
  target_workspace_id: string | null;
}

function listAudit(
  actor: AccessClaims,
  query: { action?: string; limit: number; offset: number; userId?: string; workspaceId?: string },
  requestId: string,
) {
  return runOperatorRead({
    action: "list_audit",
    actor,
    hashInput: JSON.stringify({
      action: query.action ?? "",
      actionName: "list_audit",
      userId: query.userId ?? null,
      workspaceId: query.workspaceId ?? null,
    }),
    requestId,
    targetId: SEARCH_TARGET_ID,
    targetType: "search",
    work: (client) =>
      Effect.gen(function* () {
        const found = yield* client.query<OperatorAuditRow>(
          `SELECT id, actor_subject, actor_email, action, target_type, target_id,
                  target_user_id, target_workspace_id, reason, before_state, after_state,
                  request_id, created_at
           FROM operator_actions
           WHERE ($1::uuid IS NULL OR target_user_id = $1)
             AND ($2::uuid IS NULL OR target_workspace_id = $2)
             AND ($3 = '' OR action = $3)
           ORDER BY created_at DESC, id DESC
           LIMIT $4 OFFSET $5`,
          [
            query.userId ?? null,
            query.workspaceId ?? null,
            query.action ?? "",
            query.limit + 1,
            query.offset,
          ],
        );
        const hasMore = found.rows.length > query.limit;
        const entries = found.rows.slice(0, query.limit).map((row) => ({
          action: row.action,
          actor: { email: row.actor_email, subject: row.actor_subject },
          after_state: scrubAfterState(row.after_state),
          before_state: scrubAuditStateValue(row.before_state),
          created_at: isoDateTime(row.created_at),
          id: row.id,
          reason: row.reason,
          request_id: row.request_id,
          target_id: row.target_id,
          target_type: row.target_type,
          target_user_id: row.target_user_id,
          target_workspace_id: row.target_workspace_id,
        }));
        return {
          after: {
            action: query.action ?? "",
            count: entries.length,
            userId: query.userId ?? null,
            workspaceId: query.workspaceId ?? null,
          },
          result: { entries, has_more: hasMore, limit: query.limit, offset: query.offset },
        };
      }),
  });
}

export function createOperatorSearchService(): OperatorSearchService {
  return { inspectUser, inspectWorkspace, listAudit, searchUsers, searchWorkspaces };
}
