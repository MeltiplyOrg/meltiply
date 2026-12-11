import type { AccessClaims } from "@meltiply/auth";
import type { EffectTransactionClient } from "@meltiply/database";
import {
  ensureWorkspaceEntitlement,
  loadWorkspaceEntitlementOrDefault,
} from "@meltiply/database/entitlements";
import type { DatabaseError, WorkspaceEntitlementRecord } from "@meltiply/domain";
import { Effect } from "effect";
import type { z } from "zod";

import { CoreApiError } from "./api-errors";
import { withSystemTransactionEffect } from "./database";
import type { Database } from "./bindings";
import { hashIdempotencyRequestEffect } from "./idempotency";
import {
  appendOperatorAudit,
  lockOperatorActionReplay,
  type OperatorJsonValue,
} from "./operator-audit";
import {
  OperatorBanReceipt,
  OperatorOverridesReceipt,
  OperatorWorkspaceMutationReceipt,
} from "./contract/operator-management";

type OperatorBanReceiptBody = z.output<typeof OperatorBanReceipt>;
type OperatorOverridesReceiptBody = z.output<typeof OperatorOverridesReceipt>;
type OperatorWorkspaceMutationReceiptBody = z.output<typeof OperatorWorkspaceMutationReceipt>;
import { entitlementSummary, userColumns, type OperatorUserRow } from "./operator-data";
import { createOperatorSearchService, type OperatorSearchService } from "./operator-search";

export interface OperatorOverridesInput {
  maxConnectedAccounts?: number | null;
  maxDailyPublishes?: number | null;
  maxStorageBytes?: number | null;
  planTier?: WorkspaceEntitlementRecord["planTier"];
  reason: string;
}

type BanEffect = Effect.Effect<
  { replayed: boolean; value: OperatorBanReceiptBody },
  CoreApiError | DatabaseError,
  Database
>;
type OverridesEffect = Effect.Effect<
  { replayed: boolean; value: OperatorOverridesReceiptBody },
  CoreApiError | DatabaseError,
  Database
>;
type WorkspaceMutationEffect = Effect.Effect<
  { replayed: boolean; value: OperatorWorkspaceMutationReceiptBody },
  CoreApiError | DatabaseError,
  Database
>;

export interface OperatorManagementService extends OperatorSearchService {
  banUser(
    actor: AccessClaims,
    userId: string,
    reason: string,
    key: string,
    requestId: string,
  ): BanEffect;
  setPublishingFrozen(
    actor: AccessClaims,
    workspaceId: string,
    frozen: boolean,
    reason: string,
    key: string,
    requestId: string,
  ): WorkspaceMutationEffect;
  setWorkspaceOverrides(
    actor: AccessClaims,
    workspaceId: string,
    input: OperatorOverridesInput,
    key: string,
    requestId: string,
  ): OverridesEffect;
  suspendWorkspace(
    actor: AccessClaims,
    workspaceId: string,
    behavior: "suspend" | "unsuspend",
    reason: string,
    key: string,
    requestId: string,
  ): WorkspaceMutationEffect;
  unbanUser(
    actor: AccessClaims,
    userId: string,
    reason: string,
    key: string,
    requestId: string,
  ): BanEffect;
}

function operatorMutationTransaction<T>(options: {
  action: string;
  actor: AccessClaims;
  hashInput: string;
  key: string;
  reason: string;
  requestId: string;
  parseReplay: (value: OperatorJsonValue) => T;
  run: (
    client: EffectTransactionClient,
  ) => Effect.Effect<{ before: unknown; receipt: unknown; value: T }, CoreApiError | DatabaseError>;
  targetId: string;
  targetType: "user" | "workspace";
  targetUserId?: string | null;
  targetWorkspaceId?: string | null;
}): Effect.Effect<{ replayed: boolean; value: T }, CoreApiError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const requestHash = yield* hashIdempotencyRequestEffect(options.hashInput);
    return yield* withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        const prior = yield* lockOperatorActionReplay(
          client,
          options.actor.subject,
          options.key,
          requestHash,
          options.action,
        );
        if (prior) return { replayed: true, value: options.parseReplay(prior.after_state) };
        const { before, receipt, value } = yield* options.run(client);
        yield* appendOperatorAudit(client, options.actor, {
          action: options.action,
          after: receipt,
          before,
          idempotencyKey: options.key,
          reason: options.reason,
          requestHash,
          requestId: options.requestId,
          targetId: options.targetId,
          targetType: options.targetType,
          targetUserId: options.targetUserId ?? null,
          targetWorkspaceId: options.targetWorkspaceId ?? null,
        });
        return { replayed: false, value };
      }),
    );
  });
}

function mutateUser(action: "ban_user" | "unban_user") {
  return (actor: AccessClaims, userId: string, reason: string, key: string, requestId: string) =>
    operatorMutationTransaction({
      action,
      actor,
      hashInput: JSON.stringify({ action, reason, userId }),
      key,
      reason,
      requestId,
      targetId: userId,
      parseReplay: (value) => OperatorBanReceipt.parse(value),
      targetType: "user",
      targetUserId: userId,
      run: (client) =>
        Effect.gen(function* () {
          const found = yield* client.query<OperatorUserRow>(
            `SELECT ${userColumns} FROM users u LEFT JOIN "user" au ON au.id = u.auth_user_id WHERE u.id = $1 FOR UPDATE OF u`,
            [userId],
          );
          const user = found.rows[0];
          if (!user) {
            return yield* Effect.fail(
              new CoreApiError(404, "user_not_found", "The user was not found."),
            );
          }
          const banned = action === "ban_user";
          const banReason = user.ban_reason;
          yield* client.query(
            `UPDATE "user" SET banned = $2, "banReason" = $3, "banExpires" = NULL, "updatedAt" = now()
             WHERE id = $1`,
            [user.auth_user_id, banned, banned ? reason : null],
          );
          if (banned) {
            yield* client.query(
              `UPDATE users SET suspended_at = COALESCE(suspended_at, now()), suspension_reason = COALESCE(suspension_reason, $2), updated_at = now() WHERE id = $1`,
              [user.id, reason],
            );
            yield* client.query(`DELETE FROM "session" WHERE "userId" = $1`, [user.auth_user_id]);
          } else {
            yield* client.query(
              `UPDATE users SET suspended_at = NULL, suspension_reason = NULL, updated_at = now()
               WHERE id = $1 AND suspension_reason = $2`,
              [user.id, banReason],
            );
          }
          const value = { banned, user_id: user.id };
          return {
            before: { banned: user.banned, suspended: user.suspended_at !== null },
            receipt: value,
            value,
          };
        }),
    });
}

type EntitlementAction =
  | "set_publishing_frozen"
  | "set_workspace_overrides"
  | "suspend_workspace"
  | "unsuspend_workspace";

function applyEntitlementChange(
  client: EffectTransactionClient,
  action: EntitlementAction,
  workspaceId: string,
  input: { frozen?: boolean; overrides?: OperatorOverridesInput },
  reason: string,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    if (action === "suspend_workspace") {
      yield* client.query(
        `UPDATE workspace_entitlements
         SET status = 'suspended', suspended_at = now(), suspension_reason = $2, updated_at = now()
         WHERE org_id = $1`,
        [workspaceId, reason],
      );
    } else if (action === "unsuspend_workspace") {
      yield* client.query(
        `UPDATE workspace_entitlements
         SET status = 'active', suspended_at = NULL, suspension_reason = NULL, updated_at = now()
         WHERE org_id = $1`,
        [workspaceId],
      );
    } else if (action === "set_publishing_frozen") {
      yield* client.query(
        "UPDATE workspace_entitlements SET publishing_frozen = $2, updated_at = now() WHERE org_id = $1",
        [workspaceId, input.frozen === true],
      );
    } else {
      const o = input.overrides;
      if (!o) {
        return yield* Effect.fail(
          new CoreApiError(500, "internal_error", "Operator overrides were not supplied."),
        );
      }
      yield* client.query(
        `UPDATE workspace_entitlements SET
           plan_tier = COALESCE($2, plan_tier),
           override_connected_accounts = CASE WHEN $3 THEN $4 ELSE override_connected_accounts END,
           override_daily_publishes = CASE WHEN $5 THEN $6 ELSE override_daily_publishes END,
           override_storage_bytes = CASE WHEN $7 THEN $8 ELSE override_storage_bytes END,
           updated_at = now()
         WHERE org_id = $1`,
        [
          workspaceId,
          o.planTier ?? null,
          o.maxConnectedAccounts !== undefined,
          o.maxConnectedAccounts ?? null,
          o.maxDailyPublishes !== undefined,
          o.maxDailyPublishes ?? null,
          o.maxStorageBytes !== undefined,
          o.maxStorageBytes ?? null,
        ],
      );
    }
  });
}

type EntitlementMutationOutcome =
  | { after: unknown; replayed: true }
  | { afterRecord: WorkspaceEntitlementRecord; replayed: false };

function runEntitlementMutation(
  action: EntitlementAction,
  options: {
    actor: AccessClaims;
    input: { frozen?: boolean; overrides?: OperatorOverridesInput };
    key: string;
    reason: string;
    requestId: string;
    workspaceId: string;
  },
): Effect.Effect<
  { replayed: boolean; value: EntitlementMutationOutcome },
  CoreApiError | DatabaseError,
  Database
> {
  const { actor, input, key, reason, requestId, workspaceId } = options;
  return operatorMutationTransaction({
    action,
    actor,
    hashInput: JSON.stringify({ action, input, reason, workspaceId }),
    key,
    parseReplay: (value): EntitlementMutationOutcome => ({ after: value, replayed: true }),
    reason,
    requestId,
    targetId: workspaceId,
    targetType: "workspace",
    targetWorkspaceId: workspaceId,
    run: (client) =>
      Effect.gen(function* () {
        const org = yield* client.query<{ id: string }>(
          "SELECT id FROM organizations WHERE id = $1 FOR UPDATE",
          [workspaceId],
        );
        if (!org.rows[0]) {
          return yield* Effect.fail(
            new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
          );
        }
        yield* ensureWorkspaceEntitlement(client, workspaceId);
        yield* client.query(
          "SELECT org_id FROM workspace_entitlements WHERE org_id = $1 FOR UPDATE",
          [workspaceId],
        );
        const beforeRecord = yield* loadWorkspaceEntitlementOrDefault(client, workspaceId);
        yield* applyEntitlementChange(client, action, workspaceId, input, reason);
        const afterRecord = yield* loadWorkspaceEntitlementOrDefault(client, workspaceId);
        const receipt =
          action === "set_workspace_overrides"
            ? { ...entitlementSummary(afterRecord), workspace_id: workspaceId }
            : {
                publishing_frozen: afterRecord.publishingFrozen,
                status: afterRecord.status,
                workspace_id: workspaceId,
              };
        return {
          before: entitlementSummary(beforeRecord),
          receipt,
          value: { afterRecord, replayed: false } as const,
        };
      }),
  });
}

function workspaceMutationReceipt(
  record: WorkspaceEntitlementRecord,
  workspaceId: string,
): OperatorWorkspaceMutationReceiptBody {
  return {
    publishing_frozen: record.publishingFrozen,
    status: record.status,
    workspace_id: workspaceId,
  };
}

function overridesReceipt(
  record: WorkspaceEntitlementRecord,
  workspaceId: string,
): OperatorOverridesReceiptBody {
  return { ...entitlementSummary(record), workspace_id: workspaceId };
}

export function createOperatorManagementService(): OperatorManagementService {
  return {
    ...createOperatorSearchService(),
    banUser: mutateUser("ban_user"),
    setPublishingFrozen: (actor, workspaceId, frozen, reason, key, requestId) =>
      Effect.map(
        runEntitlementMutation("set_publishing_frozen", {
          actor,
          input: { frozen },
          key,
          reason,
          requestId,
          workspaceId,
        }),
        (result) => ({
          replayed: result.replayed,
          value: result.value.replayed
            ? OperatorWorkspaceMutationReceipt.parse(result.value.after)
            : workspaceMutationReceipt(result.value.afterRecord, workspaceId),
        }),
      ),
    setWorkspaceOverrides: (actor, workspaceId, input, key, requestId) =>
      Effect.map(
        runEntitlementMutation("set_workspace_overrides", {
          actor,
          input: { overrides: input },
          key,
          reason: input.reason,
          requestId,
          workspaceId,
        }),
        (result) => ({
          replayed: result.replayed,
          value: result.value.replayed
            ? OperatorOverridesReceipt.parse(result.value.after)
            : overridesReceipt(result.value.afterRecord, workspaceId),
        }),
      ),
    suspendWorkspace: (actor, workspaceId, behavior, reason, key, requestId) =>
      Effect.map(
        runEntitlementMutation(
          behavior === "suspend" ? "suspend_workspace" : "unsuspend_workspace",
          { actor, input: {}, key, reason, requestId, workspaceId },
        ),
        (result) => ({
          replayed: result.replayed,
          value: result.value.replayed
            ? OperatorWorkspaceMutationReceipt.parse(result.value.after)
            : workspaceMutationReceipt(result.value.afterRecord, workspaceId),
        }),
      ),
    unbanUser: mutateUser("unban_user"),
  };
}
