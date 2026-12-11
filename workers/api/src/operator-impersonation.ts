import type { AccessClaims, JwtIdentity } from "@meltiply/auth";
import type { EffectTransactionClient } from "@meltiply/database";
import { isoDateTime, type DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";

import { CoreApiError } from "./api-errors";
import type { Database } from "./bindings";
import {
  OperatorImpersonationReceipt,
  type ImpersonationStatusBody,
  type OperatorImpersonationReceiptBody,
} from "./contract/impersonation";
import { withSystemTransactionEffect } from "./database";
import type { ApiWorkerEnv } from "./env";
import { applicationOrigin, deploymentSettings } from "./env";
import { hashIdempotencyRequestEffect } from "./idempotency";
import { appendOperatorAudit, lockOperatorActionReplay } from "./operator-audit";

const IMPERSONATION_TTL_MS = 30 * 60 * 1000;

export interface OperatorImpersonationService {
  current(
    env: ApiWorkerEnv,
    identity: JwtIdentity,
  ): Effect.Effect<ImpersonationStatusBody, CoreApiError | DatabaseError, Database>;
  end(
    identity: JwtIdentity,
    requestId: string,
  ): Effect.Effect<{ ended: boolean }, CoreApiError | DatabaseError, Database>;
  start(
    env: ApiWorkerEnv,
    actor: AccessClaims,
    userId: string,
    reason: string,
    key: string,
    requestId: string,
  ): Effect.Effect<
    { replayed: boolean; value: OperatorImpersonationReceiptBody },
    CoreApiError | DatabaseError,
    Database
  >;
}

const INACTIVE: ImpersonationStatusBody = {
  active: false,
  expires_at: null,
  impersonated_by: null,
  return_url: null,
};

function operatorConsoleUrl(env: ApiWorkerEnv): string | null {
  const hostname = env.OPERATOR_HOSTNAME?.trim();
  if (!hostname) return null;
  const url = new URL("/operator", applicationOrigin(env));
  url.hostname = hostname;
  return url.href;
}

interface ImpersonationSessionRow extends Record<string, unknown> {
  expires_at: Date | string;
  impersonated_by: string | null;
  user_id: string;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function loadSessionEffect(client: EffectTransactionClient, sessionId: string) {
  return client.query<ImpersonationSessionRow>(
    `SELECT "userId" AS user_id, "impersonatedBy" AS impersonated_by, "expiresAt" AS expires_at
     FROM "session"
     WHERE id = $1 AND "expiresAt" > now()
     LIMIT 1`,
    [sessionId],
  );
}

function issueImpersonationSession(
  client: EffectTransactionClient,
  target: { auth_user_id: string },
  actor: AccessClaims,
) {
  return Effect.gen(function* () {
    const expiresAt = new Date(Date.now() + IMPERSONATION_TTL_MS);
    const token = randomToken();
    yield* client.query(
      `INSERT INTO "session" (
         id, token, "expiresAt", "createdAt", "updatedAt", "userId",
         "clientChannel", "impersonatedBy")
       VALUES ($1, $2, $3, now(), now(), $4, 'web', $5)`,
      [crypto.randomUUID(), token, expiresAt, target.auth_user_id, actor.subject],
    );
    return { expiresAt, token };
  });
}

function startImpersonation(
  env: ApiWorkerEnv,
  actor: AccessClaims,
  userId: string,
  reason: string,
  key: string,
  requestId: string,
) {
  return Effect.gen(function* () {
    if (deploymentSettings(env).mode !== "cloud") {
      return yield* Effect.fail(
        new CoreApiError(
          403,
          "impersonation_unavailable",
          "Impersonation is not available in this deployment mode.",
        ),
      );
    }
    const action = "impersonate_user" as const;
    const requestHash = yield* hashIdempotencyRequestEffect(
      JSON.stringify({ action, reason, userId }),
    );
    const appOrigin = applicationOrigin(env);
    return yield* withSystemTransactionEffect((client) =>
      Effect.gen(function* () {
        const prior = yield* lockOperatorActionReplay(
          client,
          actor.subject,
          key,
          requestHash,
          action,
        );
        if (prior) {
          return {
            replayed: true,
            value: OperatorImpersonationReceipt.parse(prior.after_state),
          };
        }
        const found = yield* client.query<{
          auth_user_id: string;
          email: string;
          id: string;
        }>("SELECT id, auth_user_id, email FROM users WHERE id = $1 FOR UPDATE", [userId]);
        const target = found.rows[0];
        if (!target) {
          return yield* Effect.fail(
            new CoreApiError(404, "user_not_found", "The user was not found."),
          );
        }
        const { expiresAt, token } = yield* issueImpersonationSession(client, target, actor);
        const receiptCore = {
          auth_user_id: target.auth_user_id,
          email: target.email,
          expires_at: isoDateTime(expiresAt),
          impersonated_by: actor.subject,
          handoff_url: null,
          user_id: target.id,
        };
        const stored = OperatorImpersonationReceipt.parse(receiptCore);
        yield* appendOperatorAudit(client, actor, {
          action,
          after: stored,
          before: null,
          idempotencyKey: key,
          reason,
          requestHash,
          requestId,
          targetId: target.id,
          targetType: "user",
          targetUserId: target.id,
        });
        // The fragment keeps the token out of server and proxy logs.
        const handoffUrl = `${appOrigin}/impersonate#token=${token}`;
        return { replayed: false, value: { ...stored, handoff_url: handoffUrl } };
      }),
    );
  });
}

export function createOperatorImpersonationService(): OperatorImpersonationService {
  return {
    current: (env, identity) =>
      Effect.gen(function* () {
        if (!identity.sessionId) return INACTIVE;
        const sessionId = identity.sessionId;
        return yield* withSystemTransactionEffect((client) =>
          Effect.gen(function* () {
            const found = yield* loadSessionEffect(client, sessionId);
            const row = found.rows[0];
            if (!row?.impersonated_by) return INACTIVE;
            return {
              active: true,
              expires_at: isoDateTime(row.expires_at),
              impersonated_by: row.impersonated_by,
              return_url: operatorConsoleUrl(env),
            };
          }),
        );
      }),
    end: (identity, requestId) =>
      Effect.gen(function* () {
        if (!identity.sessionId) return { ended: false };
        const sessionId = identity.sessionId;
        const requestHash = yield* hashIdempotencyRequestEffect(
          JSON.stringify({ action: "end_impersonation", sessionId }),
        );
        return yield* withSystemTransactionEffect((client) =>
          Effect.gen(function* () {
            const found = yield* loadSessionEffect(client, sessionId);
            const row = found.rows[0];
            if (!row?.impersonated_by) return { ended: false };
            const operatorSubject = row.impersonated_by;
            const target = yield* client.query<{ id: string }>(
              "SELECT id FROM users WHERE auth_user_id = $1 LIMIT 1",
              [row.user_id],
            );
            const targetUserId = target.rows[0]?.id ?? null;
            yield* appendOperatorAudit(
              client,
              { email: operatorSubject, subject: operatorSubject },
              {
                action: "end_impersonation",
                after: { impersonated_by: operatorSubject, user_id: targetUserId },
                before: { impersonated_by: operatorSubject },
                idempotencyKey: `end:${sessionId}:${requestId}`,
                reason: "impersonation_exit",
                requestHash,
                requestId,
                targetId: targetUserId ?? "00000000-0000-4000-8000-000000000000",
                targetType: "user",
                targetUserId,
              },
            );
            yield* client.query(`DELETE FROM "session" WHERE id = $1`, [sessionId]);
            return { ended: true };
          }),
        );
      }),
    start: startImpersonation,
  };
}
