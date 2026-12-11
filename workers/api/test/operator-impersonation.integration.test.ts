import { databaseOf } from "../test-support/bindings";
import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import type { JwtIdentity } from "@meltiply/auth";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { resolveActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import { systemPoolFor } from "../src/database";
import type { ApiRuntimeEnv } from "../src/bindings";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) throw new Error("MELTIPLY_DATABASE_TEST_URL is required");

const betaUserId = "10000000-0000-4000-8000-000000000002";
const betaOrgId = "20000000-0000-4000-8000-000000000002";
const betaIdentity: JwtIdentity = {
  email: "beta@meltiply.local",
  emailVerified: true,
  name: "Beta Admin",
  subject: "auth_user_local_beta",
};

interface ImpersonationSessionHolder {
  sessionId?: string;
}

const sessionHolder: ImpersonationSessionHolder = {};

function operatorEnv(overrides: Partial<ApiRuntimeEnv> = {}): ApiRuntimeEnv {
  return {
    ALLOWED_ORIGINS: "http://localhost:3000",
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "meltiply-local-auth-secret-32-chars-long",
    DB_AUTHENTICATED: { connectionString: connectionString! } as Hyperdrive,
    DB_SYSTEM: {
      connectionString: integrationDatabaseUrl(connectionString, "system"),
    } as Hyperdrive,
    DEPLOYMENT_MODE: "cloud",
    ENVIRONMENT: "test",
    MAIL: { send: async () => ({ messageId: "impersonation-test-mail" }) } as SendEmail,
    MAIL_FROM_ADDRESS: "no-reply@meltiply.test",
    OPERATOR_HOSTNAME: "localhost",
    TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    VERSION: "1.0.0-target.0",
    ...overrides,
  } satisfies ApiRuntimeEnv;
}

const baseEnv = operatorEnv();

const app = createApiApp({
  authRateLimiter: async () => ({ status: "ok" }),
  resolveActor: (environment, identity, request) =>
    resolveActor(databaseOf(environment), identity, request, "impersonation-test", environment),
  verifyAccessToken: async (_env, token) => {
    if (token !== "valid-access-token") throw new Error("invalid access token");
    return { email: "operator@meltiply.test", subject: "operator-subject-1" };
  },
  verifyJwtToken: async (_env, token) =>
    token === "impersonated-jwt" && sessionHolder.sessionId
      ? {
          ...betaIdentity,
          impersonatedBy: "operator-subject-1",
          sessionId: sessionHolder.sessionId,
        }
      : betaIdentity,
});

async function systemQuery<A extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
  const result = await systemPoolFor(databaseOf(baseEnv)).query<A>(sql, values);
  return result.rows;
}

function operatorRequest(
  path: string,
  init: { body?: unknown; key?: string; method?: string; token?: string | null } = {},
  env: ApiRuntimeEnv = baseEnv,
) {
  return app.request(
    path,
    {
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: {
        ...(init.token === null
          ? {}
          : { "Cf-Access-Jwt-Assertion": init.token ?? "valid-access-token" }),
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(init.key ? { "Idempotency-Key": init.key } : {}),
      },
      method: init.method ?? "GET",
    },
    env,
  );
}

const receiptSchema = z.object({
  auth_user_id: z.string(),
  email: z.string(),
  expires_at: z.string(),
  handoff_url: z.string().nullable(),
  impersonated_by: z.string(),
  user_id: z.string(),
});

async function startImpersonation(key = `op-impersonate-${crypto.randomUUID()}`) {
  const response = await operatorRequest(`/operator/v1/users/${betaUserId}/impersonate`, {
    body: { reason: "Support reproduction" },
    key,
    method: "POST",
  });
  return response;
}

const handoffPrefix = "http://localhost:3000/impersonate#token=";

function handoffToken(receipt: z.output<typeof receiptSchema>): string {
  expect(receipt.handoff_url).toContain(handoffPrefix);
  return receipt.handoff_url?.slice(handoffPrefix.length) ?? "";
}

async function impersonatedSessionId(): Promise<string> {
  const rows = await systemQuery<{ id: string }>(
    `SELECT id FROM "session" WHERE "impersonatedBy" = 'operator-subject-1' ORDER BY "createdAt" DESC LIMIT 1`,
  );
  const id = rows[0]?.id;
  if (!id) throw new Error("impersonation session missing");
  return id;
}

describe("operator impersonation", () => {
  it("starts a 30-minute audited session and replays idempotently without the token", async () => {
    const key = `op-impersonate-${crypto.randomUUID()}`;
    const started = await startImpersonation(key);
    expect(started.status).toBe(200);
    const receipt = receiptSchema.parse(await started.json());
    expect(receipt.user_id).toBe(betaUserId);
    expect(receipt.impersonated_by).toBe("operator-subject-1");
    const token = handoffToken(receipt);
    const sessionRow = (
      await systemQuery<{ created_at: string; expires_at: string }>(
        `SELECT "createdAt" AS created_at, "expiresAt" AS expires_at
         FROM "session" WHERE token = $1`,
        [token],
      )
    )[0];
    expect(sessionRow).toBeDefined();
    if (!sessionRow) throw new Error("impersonation session row missing");
    const ttlMs =
      new Date(sessionRow.expires_at).getTime() - new Date(sessionRow.created_at).getTime();
    expect(ttlMs).toBeGreaterThan(29 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(30 * 60 * 1000 + 5000);
    expect(new Date(receipt.expires_at).getTime()).toBe(new Date(sessionRow.expires_at).getTime());
    const sessions = await systemQuery<{ impersonated_by: string | null }>(
      `SELECT "impersonatedBy" AS impersonated_by FROM "session" WHERE token = $1`,
      [token],
    );
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.impersonated_by).toBe("operator-subject-1");

    const audits = await systemQuery<{ action: string; reason: string }>(
      "SELECT action, reason FROM operator_actions WHERE idempotency_key = $1",
      [key],
    );
    expect(audits).toMatchObject([{ action: "impersonate_user", reason: "Support reproduction" }]);

    try {
      const replay = await startImpersonation(key);
      expect(replay.status).toBe(200);
      const replayBody = receiptSchema.parse(await replay.json());
      expect(replayBody.handoff_url).toBeNull();
      const auditCount = await systemQuery<{ count: string }>(
        "SELECT count(*)::text AS count FROM operator_actions WHERE idempotency_key = $1",
        [key],
      );
      expect(auditCount[0]?.count).toBe("1");
    } finally {
      await systemQuery(`DELETE FROM "session" WHERE token = $1`, [token]);
    }
  });

  it("reports status, blocks credential changes, attributes audit, and ends cleanly", async () => {
    const started = await startImpersonation();
    expect(started.status).toBe(200);
    const receipt = receiptSchema.parse(await started.json());
    const token = handoffToken(receipt);
    sessionHolder.sessionId = await impersonatedSessionId();
    const originalName = (
      await systemQuery<{ name: string }>("SELECT name FROM organizations WHERE id = $1", [
        betaOrgId,
      ])
    )[0]?.name;
    try {
      const status = await app.request(
        "/api/v1/impersonation",
        { headers: { Authorization: "Bearer impersonated-jwt" }, method: "GET" },
        baseEnv,
      );
      expect(status.status).toBe(200);
      await expect(status.json()).resolves.toMatchObject({
        active: true,
        impersonated_by: "operator-subject-1",
        return_url: "http://localhost:3000/operator",
      });

      const changePassword = await app.request(
        "/api/auth/change-password",
        {
          body: JSON.stringify({
            currentPassword: "MeltiplyLocal1!",
            newPassword: "ReplacementPassword123!",
          }),
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          method: "POST",
        },
        baseEnv,
      );
      expect(changePassword.status).toBe(403);
      await expect(changePassword.json()).resolves.toMatchObject({
        code: "impersonation_restricted",
      });

      const renamed = await app.request(
        `/api/v1/workspaces/${betaOrgId}`,
        {
          body: JSON.stringify({ name: "Beta Studio Renamed" }),
          headers: {
            Authorization: "Bearer impersonated-jwt",
            "Content-Type": "application/json",
            "Idempotency-Key": `op-rename-${crypto.randomUUID()}`,
          },
          method: "PATCH",
        },
        baseEnv,
      );
      expect(renamed.status).toBe(200);
      const auditRows = await systemQuery<{ impersonated_by: string | null }>(
        `SELECT impersonated_by FROM workspace_audit_entries
         WHERE org_id = $1 AND action = 'workspace.renamed'
         ORDER BY created_at DESC LIMIT 1`,
        [betaOrgId],
      );
      expect(auditRows[0]?.impersonated_by).toBe("operator-subject-1");

      const ended = await app.request(
        "/api/v1/impersonation/end",
        { headers: { Authorization: "Bearer impersonated-jwt" }, method: "POST" },
        baseEnv,
      );
      expect(ended.status).toBe(200);
      await expect(ended.json()).resolves.toMatchObject({ ended: true });

      const sessions = await systemQuery<{ count: string }>(
        'SELECT count(*)::text AS count FROM "session" WHERE id = $1',
        [sessionHolder.sessionId],
      );
      expect(sessions[0]?.count).toBe("0");
      const endAudits = await systemQuery<{ action: string }>(
        "SELECT action FROM operator_actions WHERE action = 'end_impersonation' AND target_user_id = $1 ORDER BY created_at DESC LIMIT 1",
        [betaUserId],
      );
      expect(endAudits).toHaveLength(1);

      const afterEnd = await app.request(
        "/api/v1/impersonation",
        { headers: { Authorization: "Bearer beta" }, method: "GET" },
        baseEnv,
      );
      expect(afterEnd.status).toBe(200);
      await expect(afterEnd.json()).resolves.toMatchObject({ active: false });
    } finally {
      await systemQuery(`DELETE FROM "session" WHERE token = $1`, [token]);
      if (originalName) {
        await systemQuery("UPDATE organizations SET name = $1 WHERE id = $2", [
          originalName,
          betaOrgId,
        ]);
      }
      sessionHolder.sessionId = undefined;
    }
  });

  it("is unavailable in selfhost mode and requires operator Access", async () => {
    const noAccess = await operatorRequest(`/operator/v1/users/${betaUserId}/impersonate`, {
      body: { reason: "Support" },
      key: `op-impersonate-noaccess-${crypto.randomUUID()}`,
      method: "POST",
      token: null,
    });
    expect(noAccess.status).toBe(403);

    const selfhost = await operatorRequest(
      `/operator/v1/users/${betaUserId}/impersonate`,
      {
        body: { reason: "Support" },
        key: `op-impersonate-selfhost-${crypto.randomUUID()}`,
        method: "POST",
      },
      operatorEnv({ DEPLOYMENT_MODE: "selfhost" }),
    );
    expect(selfhost.status).toBe(403);
    await expect(selfhost.json()).resolves.toMatchObject({
      error: { code: "impersonation_unavailable" },
    });
  });
});
