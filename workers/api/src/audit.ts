import { Effect } from "effect";
import type { EffectTransactionClient } from "@meltiply/database";
import type { DatabaseError } from "@meltiply/domain";

import type { ResolvedActor } from "./actor-types";
import { withSystemTransactionEffect } from "./database";
import { sha256Hex } from "./crypto";
import { Database } from "./bindings";

interface AuditActor {
  displayName: string | null;
  email: string;
  impersonatedBy: string | null;
  userId: string;
}

interface WorkspaceAuditEntry {
  action: string;
  actor: AuditActor;
  after?: unknown;
  before?: unknown;
  orgId: string;
  requestId: string;
  targetId: string;
  targetType: string;
}

export function recordWorkspaceAuditEffect(
  client: EffectTransactionClient,
  entry: WorkspaceAuditEntry,
): Effect.Effect<void, DatabaseError> {
  return client
    .query(
      `INSERT INTO workspace_audit_entries (
         org_id, actor_user_id, actor_email, actor_display_name, impersonated_by,
         action, target_type, target_id, before_state, after_state, request_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)`,
      [
        entry.orgId,
        entry.actor.userId,
        entry.actor.email,
        entry.actor.displayName,
        entry.actor.impersonatedBy,
        entry.action,
        entry.targetType,
        entry.targetId,
        entry.before === undefined ? null : JSON.stringify(entry.before),
        entry.after === undefined ? null : JSON.stringify(entry.after),
        entry.requestId,
      ],
    )
    .pipe(Effect.asVoid);
}

interface InternalActorRow extends Record<string, unknown> {
  display_name: string | null;
  email: string;
  id: string;
}

export function auditActorFrom(row: InternalActorRow): AuditActor {
  return {
    displayName: row.display_name,
    email: row.email,
    impersonatedBy: null,
    userId: row.id,
  };
}

export function auditActorFromResolved(actor: ResolvedActor): AuditActor {
  return {
    displayName: actor.displayName,
    email: actor.email,
    impersonatedBy: actor.impersonatedBy ?? null,
    userId: actor.userId,
  };
}

export function recordWorkspaceAuditBestEffort(
  entry: WorkspaceAuditEntry,
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.flatMap(Database, ({ system }) =>
    system?.connectionString
      ? withSystemTransactionEffect((client) => recordWorkspaceAuditEffect(client, entry))
      : Effect.void,
  );
}

export function recordWorkspaceAuditOnceBestEffort(
  entry: Omit<WorkspaceAuditEntry, "requestId">,
  operation: string,
  idempotencyKey: string,
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.gen(function* () {
    const { system } = yield* Database;
    if (!system?.connectionString) return;
    const digest = yield* Effect.promise(() => sha256Hex(`${operation}\u0000${idempotencyKey}`));
    const requestId = `idempotency:${digest}`;
    yield* withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        yield* client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [requestId]);
        const existing = yield* client.query(
          `SELECT 1 FROM workspace_audit_entries
           WHERE org_id = $1 AND request_id = $2 AND action = $3 AND target_id = $4
           LIMIT 1`,
          [entry.orgId, requestId, entry.action, entry.targetId],
        );
        if (existing.rows.length === 0) {
          yield* recordWorkspaceAuditEffect(client, { ...entry, requestId });
        }
      }),
    );
  });
}
