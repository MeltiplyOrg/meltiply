import type { AccessClaims } from "@meltiply/auth";
import type { EffectTransactionClient } from "@meltiply/database";
import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";

import { CoreApiError } from "./api-errors";
import { sha256Hex } from "./crypto";

const AUDIT_CHAIN_LOCK_KEY = 920_309_041;

export type OperatorJsonValue =
  | string
  | number
  | boolean
  | null
  | OperatorJsonValue[]
  | { [key: string]: OperatorJsonValue };

export interface OperatorAuditEntry {
  action: string;
  after: unknown;
  before: unknown;
  idempotencyKey: string;
  reason: string;
  requestHash: string;
  requestId: string;
  targetId: string;
  targetType: "distribution" | "search" | "user" | "workspace";
  targetUserId?: string | null;
  targetWorkspaceId?: string | null;
}

interface OperatorAuditReplay extends Record<string, unknown> {
  action: string;
  after_state: OperatorJsonValue;
  id: string;
  request_hash: string;
  target_id: string;
}

export function lockOperatorActionReplay(
  client: EffectTransactionClient,
  actorSubject: string,
  idempotencyKey: string,
  requestHash: string,
  action: string,
): Effect.Effect<OperatorAuditReplay | null, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    yield* client.query(
      `INSERT INTO operator_action_locks (actor_subject, idempotency_key)
       VALUES ($1, $2)
       ON CONFLICT (actor_subject, idempotency_key) DO NOTHING`,
      [actorSubject, idempotencyKey],
    );
    yield* client.query(
      `SELECT actor_subject
       FROM operator_action_locks
       WHERE actor_subject = $1 AND idempotency_key = $2
       FOR UPDATE`,
      [actorSubject, idempotencyKey],
    );
    const replay = yield* client.query<OperatorAuditReplay>(
      `SELECT id, action, target_id, request_hash, after_state
       FROM operator_actions
       WHERE actor_subject = $1 AND idempotency_key = $2`,
      [actorSubject, idempotencyKey],
    );
    const prior = replay.rows[0];
    if (!prior) return null;
    if (prior.request_hash !== requestHash || prior.action !== action) {
      return yield* Effect.fail(
        new CoreApiError(
          409,
          "idempotency_conflict",
          "The Idempotency-Key was already used for another operator action.",
        ),
      );
    }
    return prior;
  });
}

export function appendOperatorAudit(
  client: EffectTransactionClient,
  actor: AccessClaims,
  entry: OperatorAuditEntry,
): Effect.Effect<string, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    yield* client.query("SELECT pg_advisory_xact_lock($1)", [AUDIT_CHAIN_LOCK_KEY]);
    const previous = yield* client.query<{ entry_hash: string | null }>(
      `SELECT entry_hash FROM operator_actions
       WHERE entry_hash IS NOT NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    );
    const prevHash = previous.rows[0]?.entry_hash ?? null;
    const canonical = JSON.stringify({
      action: entry.action,
      actor_subject: actor.subject,
      after: entry.after,
      before: entry.before,
      idempotency_key: entry.idempotencyKey,
      prev_hash: prevHash,
      reason: entry.reason,
      request_id: entry.requestId,
      target_id: entry.targetId,
      target_type: entry.targetType,
    });
    const entryHash = yield* Effect.promise(() => sha256Hex(canonical));
    const inserted = yield* client.query<{ id: string }>(
      `INSERT INTO operator_actions (
         action, actor_subject, actor_email, idempotency_key, request_hash, request_id,
         reason, target_type, target_id, target_user_id, target_workspace_id,
         before_state, after_state, prev_hash, entry_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15)
       RETURNING id`,
      [
        entry.action,
        actor.subject,
        actor.email,
        entry.idempotencyKey,
        entry.requestHash,
        entry.requestId,
        entry.reason,
        entry.targetType,
        entry.targetId,
        entry.targetUserId ?? null,
        entry.targetWorkspaceId ?? null,
        JSON.stringify(entry.before),
        JSON.stringify(entry.after),
        prevHash,
        entryHash,
      ],
    );
    const row = inserted.rows[0];
    if (!row) {
      return yield* Effect.fail(
        new CoreApiError(500, "internal_error", "The operator audit entry could not be recorded."),
      );
    }
    return row.id;
  });
}
