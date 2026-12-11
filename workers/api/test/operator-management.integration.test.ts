import { databaseOf } from "../test-support/bindings";
import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import type { JwtIdentity } from "@meltiply/auth";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  fakePlatformCapability,
  fakeProviderAdapter,
  fakeProviderRegistry,
} from "../../automation/test/test-doubles";
import { resolveActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import { systemPoolFor } from "../src/database";
import type { ApiRuntimeEnv } from "../src/bindings";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) throw new Error("MELTIPLY_DATABASE_TEST_URL is required");

const alphaUserId = "10000000-0000-4000-8000-000000000001";
const betaUserId = "10000000-0000-4000-8000-000000000002";
const alphaOrgId = "20000000-0000-4000-8000-000000000001";
const betaOrgId = "20000000-0000-4000-8000-000000000002";
const alphaProfileId = "a0000000-0000-4000-8000-000000000001";
const betaProfileId = "a0000000-0000-4000-8000-000000000002";
const operatorAccountId = "fa000000-0000-4000-8000-000000000309";
const operatorPostId = "fb000000-0000-4000-8000-000000000309";
const operatorDistributionId = "fc000000-0000-4000-8000-000000000309";

function operatorEnv(overrides: Partial<ApiRuntimeEnv> = {}): ApiRuntimeEnv {
  return {
    ALLOWED_ORIGINS: "http://localhost:3000",
    APP_URL: "http://localhost:3000",
    BETTER_AUTH_SECRET: "meltiply-local-auth-secret-32-chars-long",
    DB_AUTHENTICATED: { connectionString } as Hyperdrive,
    DB_SYSTEM: {
      connectionString: integrationDatabaseUrl(connectionString, "system"),
    } as Hyperdrive,
    DEPLOYMENT_MODE: "cloud",
    ENVIRONMENT: "test",
    MAIL: { send: async () => ({ messageId: "operator-test-mail" }) } as SendEmail,
    MAIL_FROM_ADDRESS: "no-reply@meltiply.test",
    OPERATOR_HOSTNAME: "localhost",
    TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    VERSION: "1.0.0-target.0",
    ...overrides,
  } satisfies ApiRuntimeEnv;
}

const baseEnv = operatorEnv();

const betaIdentity: JwtIdentity = {
  email: "beta@meltiply.local",
  emailVerified: true,
  name: "Beta Admin",
  subject: "auth_user_local_beta",
};

const app = createApiApp({
  authRateLimiter: async () => ({ status: "ok" }),
  providerRegistry: fakeProviderRegistry({
    threads: fakeProviderAdapter("threads", {
      capability: fakePlatformCapability("threads", { publish: true }),
      lookupPublication: async () => ({ state: "not_found" as const }),
      publish: async () => ({ outcome: "confirmed_success" as const }),
      retryPolicy: { baseDelaySeconds: 15, maxAttempts: 5, maxDelaySeconds: 300 },
    }),
  }),
  resolveActor: (environment, identity, request) =>
    resolveActor(databaseOf(environment), identity, request, "operator-test", environment),
  verifyAccessToken: async (_env, token) => {
    if (token !== "valid-access-token") throw new Error("invalid access token");
    return { email: "operator@meltiply.test", subject: "operator-subject-1" };
  },
  verifyJwtToken: async () => betaIdentity,
});

type OperatorRequestBody = {
  reason: string;
  frozen?: boolean;
  max_daily_publishes?: number | null;
};

function operatorRequest(
  path: string,
  init: { body?: OperatorRequestBody; key?: string; method?: string; token?: string | null } = {},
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

const errorBody = z.object({ error: z.object({ code: z.string() }) });

async function systemQuery<A extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
  const result = await systemPoolFor(databaseOf(baseEnv)).query<A>(sql, values);
  return result.rows;
}

describe("operator management API", () => {
  it("requires a verified Access identity on the operator hostname", async () => {
    const noToken = await operatorRequest("/operator/v1/users/search", { token: null });
    expect(noToken.status).toBe(403);

    const badToken = await operatorRequest("/operator/v1/users/search", { token: "wrong" });
    expect(badToken.status).toBe(403);

    const wrongHost = await operatorRequest(
      "/operator/v1/users/search",
      {},
      operatorEnv({ OPERATOR_HOSTNAME: "operator.meltiply.test" }),
    );
    expect(wrongHost.status).toBe(403);

    const ok = await operatorRequest("/operator/v1/users/search?q=alpha@meltiply.local");
    expect(ok.status).toBe(200);
  });

  it("searches users by email and social handle and inspects usage and failures", async () => {
    await systemQuery(
      `INSERT INTO platform_accounts (id, org_id, brand_profile_id, platform, platform_user_id, username, access_token)
       VALUES ($1, $2, $3, 'threads', 'op-thread-user', 'op.handle', 'seeded-token')
       ON CONFLICT (id) DO NOTHING`,
      [operatorAccountId, alphaOrgId, alphaProfileId],
    );
    await systemQuery(
      `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
       VALUES ($1, $2, $3, 'Operator probe', 'Probe text', 'active')
       ON CONFLICT (id) DO NOTHING`,
      [operatorPostId, alphaOrgId, alphaProfileId],
    );
    await systemQuery(
      `INSERT INTO distributions (id, org_id, brand_profile_id, post_id, platform_account_id, platform, status, attachment_ids, failure_code, failure_retryable)
       VALUES ($1, $2, $3, $4, $5, 'threads', 'failed', NULL, 'provider_error', TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [operatorDistributionId, alphaOrgId, alphaProfileId, operatorPostId, operatorAccountId],
    );
    await systemQuery(
      `INSERT INTO workspace_entitlements (org_id, plan_tier)
       VALUES ($1, 'pro')
       ON CONFLICT (org_id) DO UPDATE SET plan_tier = 'pro', updated_at = now()`,
      [alphaOrgId],
    );
    try {
      const byEmail = await operatorRequest("/operator/v1/users/search?q=alpha@meltiply.local");
      expect(byEmail.status).toBe(200);
      const byEmailBody = z
        .object({ users: z.array(z.object({ id: z.string(), email: z.string() })) })
        .parse(await byEmail.json());
      expect(byEmailBody.users.map((u) => u.id)).toContain(alphaUserId);

      const byHandle = await operatorRequest("/operator/v1/users/search?q=op.handle");
      const byHandleBody = z
        .object({ users: z.array(z.object({ id: z.string() })) })
        .parse(await byHandle.json());
      expect(byHandleBody.users.map((u) => u.id)).toContain(alphaUserId);

      const inspected = await operatorRequest(`/operator/v1/users/${alphaUserId}`);
      expect(inspected.status).toBe(200);
      const detail = z
        .object({
          email: z.string(),
          workspaces: z.array(
            z
              .object({
                id: z.string(),
                plan_tier: z.string(),
                connected_channels: z.array(
                  z.object({ handle: z.string().nullable(), platform: z.string() }),
                ),
                recent_failed_distributions: z.array(
                  z.object({ failure_code: z.string().nullable(), platform: z.string() }),
                ),
              })
              .loose(),
          ),
        })
        .parse(await inspected.json());
      const alphaWorkspace = detail.workspaces.find((w) => w.id === alphaOrgId);
      expect(alphaWorkspace?.plan_tier).toBe("pro");
      expect(alphaWorkspace?.connected_channels).toContainEqual(
        expect.objectContaining({ handle: "op.handle", platform: "threads" }),
      );
      expect(alphaWorkspace?.recent_failed_distributions).toContainEqual(
        expect.objectContaining({ failure_code: "provider_error", platform: "threads" }),
      );

      const audits = await systemQuery<{ action: string }>(
        "SELECT action FROM operator_actions WHERE actor_subject = 'operator-subject-1' AND action IN ('search_users', 'inspect_user')",
      );
      expect(audits.length).toBeGreaterThanOrEqual(2);
    } finally {
      await systemQuery(
        `INSERT INTO workspace_entitlements (org_id, plan_tier)
         VALUES ($1, 'free')
         ON CONFLICT (org_id) DO UPDATE SET plan_tier = 'free', updated_at = now()`,
        [alphaOrgId],
      );
      await systemQuery("DELETE FROM distributions WHERE id = $1", [operatorDistributionId]);
      await systemQuery("DELETE FROM posts WHERE id = $1", [operatorPostId]);
      await systemQuery("DELETE FROM platform_accounts WHERE id = $1", [operatorAccountId]);
    }
  });

  it("searches workspaces and inspects members", async () => {
    const found = await operatorRequest("/operator/v1/workspaces/search?q=alpha-studio");
    expect(found.status).toBe(200);
    const body = z
      .object({ workspaces: z.array(z.object({ id: z.string(), slug: z.string() })) })
      .parse(await found.json());
    expect(body.workspaces.map((w) => w.id)).toContain(alphaOrgId);

    const inspected = await operatorRequest(`/operator/v1/workspaces/${alphaOrgId}`);
    expect(inspected.status).toBe(200);
    const detail = z
      .object({
        members: z.array(z.object({ email: z.string(), role: z.string() })),
        entitlements: z.object({ plan_tier: z.string(), status: z.string() }),
      })
      .parse(await inspected.json());
    expect(detail.members.map((m) => m.email)).toContain("alpha@meltiply.local");
    expect(detail.entitlements.status).toBe("active");
  });

  it("bans and unbans a user, revoking sessions immediately, with audit and replay safety", async () => {
    const sessionId = `operator-test-session-${crypto.randomUUID()}`;
    await systemQuery(
      `INSERT INTO "session" (id, token, "expiresAt", "userId")
       VALUES ($1, $2, now() + interval '1 day', 'auth_user_local_beta')`,
      [sessionId, `token-${sessionId}`],
    );
    const key = `operator-ban-${crypto.randomUUID()}`;
    try {
      const banned = await operatorRequest(`/operator/v1/users/${betaUserId}/ban`, {
        body: { reason: "Abuse investigation" },
        key,
        method: "POST",
      });
      expect(banned.status).toBe(200);
      await expect(banned.json()).resolves.toMatchObject({ banned: true, user_id: betaUserId });

      const authRows = await systemQuery<{ banned: boolean; banReason: string | null }>(
        `SELECT banned, "banReason" AS "banReason" FROM "user" WHERE id = 'auth_user_local_beta'`,
      );
      expect(authRows[0]).toMatchObject({ banned: true, banReason: "Abuse investigation" });
      const internal = await systemQuery<{ suspended_at: string | null }>(
        "SELECT suspended_at FROM users WHERE id = $1",
        [betaUserId],
      );
      expect(internal[0]?.suspended_at).not.toBeNull();
      const sessions = await systemQuery<{ count: string }>(
        `SELECT count(*)::text AS count FROM "session" WHERE id = $1`,
        [sessionId],
      );
      expect(sessions[0]?.count).toBe("0");

      const audit = await systemQuery<{ action: string; reason: string }>(
        "SELECT action, reason FROM operator_actions WHERE idempotency_key = $1",
        [key],
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: "ban_user", reason: "Abuse investigation" });

      await expect(
        resolveActor(
          databaseOf(baseEnv),
          betaIdentity,
          new Request("https://api.test/api/v1/users/me"),
          "op-test",
          baseEnv,
        ),
      ).rejects.toMatchObject({ code: "account_suspended" });

      const replay = await operatorRequest(`/operator/v1/users/${betaUserId}/ban`, {
        body: { reason: "Abuse investigation" },
        key,
        method: "POST",
      });
      expect(replay.status).toBe(200);
      const auditAfterReplay = await systemQuery<{ count: string }>(
        "SELECT count(*)::text AS count FROM operator_actions WHERE idempotency_key = $1",
        [key],
      );
      expect(auditAfterReplay[0]?.count).toBe("1");

      const unbanned = await operatorRequest(`/operator/v1/users/${betaUserId}/unban`, {
        body: { reason: "Appeal accepted" },
        key: `operator-unban-${crypto.randomUUID()}`,
        method: "POST",
      });
      expect(unbanned.status).toBe(200);
      await expect(unbanned.json()).resolves.toMatchObject({ banned: false });
      const authAfter = await systemQuery<{ banned: boolean }>(
        `SELECT banned FROM "user" WHERE id = 'auth_user_local_beta'`,
      );
      expect(authAfter[0]?.banned).toBe(false);
    } finally {
      await systemQuery(
        `UPDATE "user" SET banned = FALSE, "banReason" = NULL, "banExpires" = NULL WHERE id = 'auth_user_local_beta'`,
      );
      await systemQuery(
        "UPDATE users SET suspended_at = NULL, suspension_reason = NULL WHERE id = $1",
        [betaUserId],
      );
      await systemQuery(`DELETE FROM "session" WHERE id = $1`, [sessionId]);
    }
  });

  it("suspends, freezes, and overrides a workspace with immediate API effect", async () => {
    await systemQuery(
      `INSERT INTO platform_accounts (id, org_id, brand_profile_id, platform, platform_user_id, username, access_token)
       VALUES ($1, $2, $3, 'threads', 'op-beta-thread-user', 'op.beta', 'seeded-token')
       ON CONFLICT (id) DO NOTHING`,
      [operatorAccountId, betaOrgId, betaProfileId],
    );
    type BetaRequestBody =
      | { brand_profile_id: string; default_text: string; title: string }
      | {
          brand_profile_id: string;
          scheduled_at: null;
          targets: Array<{ platform_account_id: string }>;
        };
    const betaRequest = async (
      path: string,
      init: { body?: BetaRequestBody; key: string; method: string },
    ) =>
      app.request(
        path,
        {
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          headers: {
            Authorization: "Bearer beta",
            "Content-Type": "application/json",
            "Idempotency-Key": init.key,
            "X-Workspace-ID": betaOrgId,
          },
          method: init.method,
        },
        baseEnv,
      );
    const scheduleOnce = async (label: string) => {
      const created = await betaRequest("/api/v1/posts", {
        body: { brand_profile_id: betaProfileId, default_text: label, title: label },
        key: `op-post-${label}-${crypto.randomUUID()}`,
        method: "POST",
      });
      expect(created.status).toBe(201);
      const post = z.object({ id: z.string() }).parse(await created.json());
      return betaRequest(`/api/v1/posts/${post.id}/schedule`, {
        body: {
          brand_profile_id: betaProfileId,
          scheduled_at: null,
          targets: [{ platform_account_id: operatorAccountId }],
        },
        key: `op-schedule-${label}-${crypto.randomUUID()}`,
        method: "POST",
      });
    };
    const operatorMutate = (suffix: string, body: OperatorRequestBody) =>
      operatorRequest(`/operator/v1/workspaces/${betaOrgId}/${suffix}`, {
        body,
        key: `op-ws-${suffix}-${crypto.randomUUID()}`,
        method: "POST",
      });
    try {
      expect((await operatorMutate("suspend", { reason: "Policy review" })).status).toBe(200);
      const suspendedSchedule = await scheduleOnce("suspended");
      expect(suspendedSchedule.status).toBe(403);
      expect(errorBody.parse(await suspendedSchedule.json()).error.code).toBe(
        "workspace_suspended",
      );

      expect((await operatorMutate("unsuspend", { reason: "Cleared" })).status).toBe(200);
      expect(
        (await operatorMutate("publishing-freeze", { frozen: true, reason: "Incident" })).status,
      ).toBe(200);
      const frozenSchedule = await scheduleOnce("frozen");
      expect(frozenSchedule.status).toBe(403);
      expect(errorBody.parse(await frozenSchedule.json()).error.code).toBe("publishing_frozen");

      expect(
        (await operatorMutate("publishing-freeze", { frozen: false, reason: "Incident over" }))
          .status,
      ).toBe(200);
      expect(
        (await operatorMutate("overrides", { reason: "Cap test", max_daily_publishes: 0 })).status,
      ).toBe(200);
      const capped = await scheduleOnce("capped");
      expect(capped.status).toBe(429);
      expect(errorBody.parse(await capped.json()).error.code).toBe("daily_publish_limit_reached");

      const cleared = await operatorMutate("overrides", {
        reason: "Clear cap",
        max_daily_publishes: null,
      });
      expect(cleared.status).toBe(200);
      await expect(cleared.json()).resolves.toMatchObject({
        overrides: { daily_publishes: null },
        workspace_id: betaOrgId,
      });
      expect((await scheduleOnce("cleared")).status).toBe(200);

      const audits = await systemQuery<{ action: string }>(
        "SELECT action FROM operator_actions WHERE target_workspace_id = $1 AND actor_subject = 'operator-subject-1'",
        [betaOrgId],
      );
      const actions = audits.map((a) => a.action);
      expect(actions).toContain("suspend_workspace");
      expect(actions).toContain("unsuspend_workspace");
      expect(actions).toContain("set_publishing_frozen");
      expect(actions).toContain("set_workspace_overrides");
    } finally {
      await systemQuery(
        `UPDATE workspace_entitlements
         SET status = 'active', suspended_at = NULL, suspension_reason = NULL,
             publishing_frozen = FALSE, override_connected_accounts = NULL,
             override_daily_publishes = NULL, override_storage_bytes = NULL, plan_tier = 'free'
         WHERE org_id = $1`,
        [betaOrgId],
      );
      await systemQuery("DELETE FROM distributions WHERE org_id = $1 AND brand_profile_id = $2", [
        betaOrgId,
        betaProfileId,
      ]);
      await systemQuery("DELETE FROM posts WHERE org_id = $1 AND brand_profile_id = $2", [
        betaOrgId,
        betaProfileId,
      ]);
      await systemQuery("DELETE FROM platform_accounts WHERE id = $1", [operatorAccountId]);
    }
  });

  it("keeps the audit log append-only", async () => {
    const rows = await systemQuery<{ id: string }>(
      "SELECT id FROM operator_actions ORDER BY created_at DESC, id DESC LIMIT 1",
    );
    const id = rows[0]?.id;
    expect(id).toBeTypeOf("string");
    await expect(
      systemPoolFor(databaseOf(baseEnv)).query(
        "UPDATE operator_actions SET reason = 'tampered' WHERE id = $1",
        [id],
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      systemPoolFor(databaseOf(baseEnv)).query("DELETE FROM operator_actions WHERE id = $1", [id]),
    ).rejects.toThrow(/append-only/);
  });

  it("keeps Better Auth admin endpoints off customer hosts and behind platform admin role", async () => {
    const customerHostAdmin = await app.request(
      "/api/auth/admin/list-users",
      { method: "GET" },
      operatorEnv({ OPERATOR_HOSTNAME: "operator.meltiply.test" }),
    );
    expect(customerHostAdmin.status).toBe(404);

    const noAccess = await app.request("/api/auth/admin/list-users", { method: "GET" }, baseEnv);
    expect(noAccess.status).toBe(404);

    const gateUserId = "auth_user_operator_gate_test";
    await systemQuery(
      `INSERT INTO "user" (id, name, email, "emailVerified")
       VALUES ($1, 'Gate Probe', 'gate-probe@meltiply.local', TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [gateUserId],
    );
    await systemQuery(
      `INSERT INTO "account" (id, "accountId", "providerId", "userId", password)
       VALUES ($1, $2, 'credential', $2,
         '0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d:51ebb76380734dbeaa0619246752b97221ef1ebff0304296c848df2b68974f91a7c07a7d5f2abd36638784a22f8161967d2b7d089c2b5e1b4fe65d72f9977914')
       ON CONFLICT (id) DO NOTHING`,
      [`account-${gateUserId}`, gateUserId],
    );
    const signIn = await app.request(
      "/api/auth/sign-in/email",
      {
        body: JSON.stringify({ email: "gate-probe@meltiply.local", password: "MeltiplyLocal1!" }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      },
      baseEnv,
    );
    expect(signIn.status).toBe(200);
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toContain("=");

    const pluginHeaders = {
      "Cf-Access-Jwt-Assertion": "valid-access-token",
      Cookie: cookie,
    };
    const pluginCall = await app.request(
      "/api/auth/admin/list-users",
      { headers: pluginHeaders, method: "GET" },
      baseEnv,
    );
    // The admin plugin surface is not shipped at all: every route answers
    // 404 even on the operator host behind a verified Access identity.
    expect(pluginCall.status).toBe(404);

    const pluginBan = await app.request(
      "/api/auth/admin/ban-user",
      {
        body: JSON.stringify({ userId: gateUserId, banReason: "probe" }),
        headers: { ...pluginHeaders, "Content-Type": "application/json" },
        method: "POST",
      },
      baseEnv,
    );
    expect(pluginBan.status).toBe(404);
    const gateRows = await systemQuery<{ banned: boolean }>(
      `SELECT banned FROM "user" WHERE id = $1`,
      [gateUserId],
    );
    expect(gateRows[0]?.banned).toBe(false);
    await systemQuery(`DELETE FROM "session" WHERE "userId" = $1`, [gateUserId]);
    await systemQuery(`DELETE FROM "account" WHERE "userId" = $1`, [gateUserId]);
    await systemQuery(`DELETE FROM "user" WHERE id = $1`, [gateUserId]);
  });

  it("lists audit entries filtered by workspace with secrets scrubbed", async () => {
    const searched = await operatorRequest("/operator/v1/users/search?q=beta@meltiply.local");
    expect(searched.status).toBe(200);
    await searched.json();

    const suspended = await operatorRequest(`/operator/v1/workspaces/${betaOrgId}/suspend`, {
      body: { reason: "Audit read probe" },
      key: `op-audit-suspend-${crypto.randomUUID()}`,
      method: "POST",
    });
    expect(suspended.status).toBe(200);
    try {
      const listed = await operatorRequest(`/operator/v1/audit?workspaceId=${betaOrgId}&limit=5`);
      expect(listed.status).toBe(200);
      const body = z
        .object({
          entries: z.array(
            z.object({
              action: z.string(),
              actor: z.object({ subject: z.string() }),
              after_state: z.unknown(),
              target_workspace_id: z.string().nullable(),
            }),
          ),
          has_more: z.boolean(),
        })
        .parse(await listed.json());
      expect(body.entries.length).toBeGreaterThan(0);
      expect(body.entries.every((e) => e.target_workspace_id === betaOrgId)).toBe(true);
      expect(body.entries.map((e) => e.action)).toContain("suspend_workspace");
      expect(body.entries.every((e) => e.actor.subject === "operator-subject-1")).toBe(true);

      const raw = await operatorRequest("/operator/v1/audit?limit=100");
      expect(raw.status).toBe(200);
      const rawText = await raw.text();
      expect(rawText).not.toContain("beta@meltiply.local");
      const page = z
        .object({ entries: z.array(z.object({ action: z.string() })), has_more: z.boolean() })
        .parse(JSON.parse(rawText) as unknown);
      expect(page.has_more).toBe(false);

      const byUser = await operatorRequest(`/operator/v1/audit?userId=${betaUserId}&limit=5`);
      expect(byUser.status).toBe(200);
      const byUserBody = z
        .object({ entries: z.array(z.object({ action: z.string() })) })
        .parse(await byUser.json());
      expect(byUserBody.entries.map((e) => e.action)).toContain("ban_user");
    } finally {
      await systemQuery(
        `UPDATE workspace_entitlements
         SET status = 'active', suspended_at = NULL, suspension_reason = NULL
         WHERE org_id = $1`,
        [betaOrgId],
      );
    }
  });

  it("stores only a query hash for operator searches, never the raw query", async () => {
    const probe = `probe-${crypto.randomUUID()}@example.local`;
    const searched = await operatorRequest(
      `/operator/v1/users/search?q=${encodeURIComponent(probe)}`,
    );
    expect(searched.status).toBe(200);
    await searched.json();

    const rows = await systemQuery<{ after_state: { count: number; q_hash: string } }>(
      `SELECT after_state FROM operator_actions
       WHERE action = 'search_users' ORDER BY created_at DESC, id DESC LIMIT 1`,
    );
    const afterState = rows[0]?.after_state;
    expect(JSON.stringify(afterState)).not.toContain(probe);
    expect(afterState).not.toHaveProperty("q");
    expect(afterState?.q_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("keeps a workspace-owner suspension through operator ban and unban", async () => {
    await systemQuery(
      "UPDATE users SET suspended_at = now(), suspension_reason = 'Owner suspension' WHERE id = $1",
      [betaUserId],
    );
    try {
      const banned = await operatorRequest(`/operator/v1/users/${betaUserId}/ban`, {
        body: { reason: "Operator ban" },
        key: `operator-ban-keep-${crypto.randomUUID()}`,
        method: "POST",
      });
      expect(banned.status).toBe(200);
      const duringBan = await systemQuery<{
        suspension_reason: string | null;
        suspended_at: string | null;
      }>("SELECT suspended_at, suspension_reason FROM users WHERE id = $1", [betaUserId]);
      expect(duringBan[0]?.suspended_at).not.toBeNull();
      expect(duringBan[0]?.suspension_reason).toBe("Owner suspension");

      const unbanned = await operatorRequest(`/operator/v1/users/${betaUserId}/unban`, {
        body: { reason: "Appeal accepted" },
        key: `operator-unban-keep-${crypto.randomUUID()}`,
        method: "POST",
      });
      expect(unbanned.status).toBe(200);
      const afterUnban = await systemQuery<{
        suspension_reason: string | null;
        suspended_at: string | null;
      }>("SELECT suspended_at, suspension_reason FROM users WHERE id = $1", [betaUserId]);
      expect(afterUnban[0]?.suspended_at).not.toBeNull();
      expect(afterUnban[0]?.suspension_reason).toBe("Owner suspension");
      const authRows = await systemQuery<{ banned: boolean }>(
        `SELECT banned FROM "user" WHERE id = 'auth_user_local_beta'`,
      );
      expect(authRows[0]?.banned).toBe(false);
    } finally {
      await systemQuery(
        `UPDATE "user" SET banned = FALSE, "banReason" = NULL, "banExpires" = NULL WHERE id = 'auth_user_local_beta'`,
      );
      await systemQuery(
        "UPDATE users SET suspended_at = NULL, suspension_reason = NULL WHERE id = $1",
        [betaUserId],
      );
    }
  });
});
