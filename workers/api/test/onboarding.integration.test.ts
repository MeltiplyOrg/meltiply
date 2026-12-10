import { databaseOf } from "../test-support/bindings";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { createHyperdrivePool } from "@meltiply/database";
import type { JwtIdentity } from "@meltiply/auth";
import type { Hono } from "hono";

import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import { createApiApp } from "../src/app";
import { systemPoolFor } from "../src/database";
import type { ApiRuntimeEnv, ApiWorkerEnvironment } from "../src/bindings";
import { sha256Hex } from "../src/crypto";

const baseSystemConnectionString = integrationDatabaseUrl(
  process.env.MELTIPLY_DATABASE_TEST_URL,
  "system",
);
const adminConnectionString = integrationDatabaseUrl(
  process.env.MELTIPLY_DATABASE_TEST_URL,
  "admin",
  process.env.MELTIPLY_DATABASE_TEST_ADMIN_URL,
);
const schema = "onboarding_lifecycle";
const isolatedDatabase = new URL(baseSystemConnectionString);
isolatedDatabase.searchParams.set("options", `-c search_path=${schema},public`);
const systemConnectionString = isolatedDatabase.href;
const adminPool = createHyperdrivePool({ connectionString: adminConnectionString });

const copiedTables = [
  "user",
  "session",
  "account",
  "verification",
  "jwks",
  "twoFactor",
  "users",
  "organizations",
  "org_members",
  "workspace_invitations",
  "workspace_audit_entries",
  "idempotency_keys",
  "usage_reconciliation_state",
  "installation_bootstrap",
  "installation_bootstrap_intent",
  "installation_onboarding",
  "workspace_entitlements",
  "reporting_preferences",
  "reporting_attribution_responses",
  "reporting_pending_reports",
  "reporting_delivery_receipts",
];

const truncatedTables = [
  "user",
  "session",
  "account",
  "verification",
  "twoFactor",
  "workspace_audit_entries",
  "idempotency_keys",
  "workspace_invitations",
  "installation_bootstrap",
  "installation_bootstrap_intent",
  "installation_onboarding",
  "workspace_entitlements",
  "reporting_preferences",
  "reporting_attribution_responses",
  "reporting_pending_reports",
  "reporting_delivery_receipts",
  "usage_reconciliation_state",
  "org_members",
  "organizations",
  "users",
];

const setupSecret = crypto.randomUUID() + crypto.randomUUID();
const authSecret = "meltiply-local-auth-secret-32-chars-long";
const authOrigin = "https://auth.onboarding.test";

beforeAll(async () => {
  for (const connection of [systemConnectionString, adminConnectionString]) {
    const url = new URL(connection);
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/meltiply")
      throw new Error("Onboarding tests require the isolated local database.");
  }
  await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await adminPool.query(`CREATE SCHEMA ${schema} AUTHORIZATION meltiply_system`);
  for (const table of copiedTables) {
    await adminPool.query(
      `CREATE TABLE ${schema}."${table}" (LIKE public."${table}" INCLUDING ALL)`,
    );
    await adminPool.query(`GRANT ALL ON ${schema}."${table}" TO meltiply_system`);
  }
  await adminPool.query(`
    CREATE TRIGGER revoke_password_sessions AFTER UPDATE OF password ON ${schema}."account"
      FOR EACH ROW EXECUTE FUNCTION public.revoke_security_sessions();
  `);
});

beforeEach(async () => {
  await systemPoolFor(databaseOf(env())).query(
    `TRUNCATE ${truncatedTables.map((table) => `"${table}"`).join(", ")}`,
  );
});

afterAll(async () => {
  await systemPoolFor(databaseOf(env())).end();
  await adminPool.query(`DROP SCHEMA ${schema} CASCADE`);
  await adminPool.end();
});

function env(): ApiRuntimeEnv {
  return {
    ALLOWED_ORIGINS: authOrigin,
    APP_URL: authOrigin,
    AUTH_SETUP_SECRET: setupSecret,
    BETTER_AUTH_SECRET: authSecret,
    DB_AUTHENTICATED: { connectionString: systemConnectionString } as Hyperdrive,
    DB_SYSTEM: { connectionString: systemConnectionString } as Hyperdrive,
    ENVIRONMENT: "test",
    VERSION: "1.0.0-target.0",
  } satisfies ApiRuntimeEnv;
}

function appWith(identities: Record<string, JwtIdentity>) {
  return createApiApp({
    authRateLimiter: async () => ({ status: "ok" }),
    verifyJwtToken: async (_env, token) => {
      const identity = identities[token];
      if (!identity) throw new Error(`unexpected bearer token ${token}`);
      return identity;
    },
  });
}

const owner = {
  email: "first-owner@onboarding.test",
  name: "First Owner",
  password: "correct horse battery staple",
  workspaceName: "Acme Studio",
};

function signUp(
  app: Hono<ApiWorkerEnvironment>,
  body: Record<string, unknown>,
  headers: Record<string, string> = { "X-Setup-Secret": setupSecret },
) {
  return app.request(
    "/api/auth/sign-up/email",
    {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers },
      method: "POST",
    },
    env(),
  );
}

async function signedUpSubject(response: Response): Promise<string> {
  const body: unknown = await response.json();
  if (
    !body ||
    typeof body !== "object" ||
    !("user" in body) ||
    !body.user ||
    typeof body.user !== "object" ||
    !("id" in body.user) ||
    typeof body.user.id !== "string"
  ) {
    throw new Error("sign-up must return a user id");
  }
  return body.user.id;
}

function onboardingRequest(
  app: Hono<ApiWorkerEnvironment>,
  token: string,
  path: string,
  init: { body?: string; headers?: Record<string, string>; method: string },
) {
  return app.request(
    `/api/v1/onboarding${path}`,
    {
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...init.headers,
      },
      method: init.method,
    },
    env(),
  );
}

interface ReportingRequestedBody {
  categories: { diagnostics: { requested: boolean }; usage: { requested: boolean } };
}

interface OnboardingProgressBody {
  completed_at: string | null;
  status: string;
  step: string;
  workspace_name: string | null;
  workspace_named: boolean;
}

async function progressOf(response: Response): Promise<OnboardingProgressBody> {
  const body: OnboardingProgressBody = await response.json();
  return body;
}

async function sharedWorkspace(): Promise<{ id: string; name: string } | undefined> {
  const result = await systemPoolFor(databaseOf(env())).query<{ id: string; name: string }>(
    `SELECT o.id, o.name
     FROM organizations o
     JOIN org_members om ON om.org_id = o.id
     JOIN users u ON u.id = om.user_id AND u.installation_owner
     ORDER BY om.created_at ASC, o.id ASC
     LIMIT 1`,
  );
  return result.rows[0];
}

async function bootstrapOwner(): Promise<{ app: Hono<ApiWorkerEnvironment>; token: string }> {
  const app = appWith({});
  const signUpResponse = await signUp(app, {
    email: owner.email,
    name: owner.name,
    password: owner.password,
    workspace_name: owner.workspaceName,
  });
  expect(signUpResponse.status).toBe(200);
  const subject = await signedUpSubject(signUpResponse);
  const ownerApp = appWith({
    [subject]: { email: owner.email, name: owner.name, subject },
  });
  const progress = await onboardingRequest(ownerApp, subject, "", { method: "GET" });
  expect(progress.status).toBe(200);
  return { app: ownerApp, token: subject };
}

describe("first-run bootstrap through the auth surface", () => {
  it("applies the chosen Workspace name to the single canonical Workspace and resumes onboarding", async () => {
    const { app, token } = await bootstrapOwner();

    const authUser = await systemPoolFor(databaseOf(env())).query<{ name: string }>(
      `SELECT name FROM "user" WHERE email = $1`,
      [owner.email],
    );
    expect(authUser.rows).toEqual([{ name: owner.name }]);

    const workspace = await sharedWorkspace();
    expect(workspace?.name).toBe(owner.workspaceName);
    const ownerCount = await systemPoolFor(databaseOf(env())).query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE installation_owner",
    );
    expect(ownerCount.rows[0]?.count).toBe("1");

    const progress = await onboardingRequest(app, token, "", { method: "GET" });
    expect(progress.status).toBe(200);
    expect(await progressOf(progress)).toMatchObject({
      completed_at: null,
      status: "in_progress",
      workspace_name: owner.workspaceName,
      workspace_named: true,
    });
  });

  it("keeps the derived default when the form omits the Workspace name", async () => {
    const app = appWith({});
    const signUpResponse = await signUp(app, {
      email: owner.email,
      name: owner.name,
      password: owner.password,
    });
    expect(signUpResponse.status).toBe(200);
    const subject = await signedUpSubject(signUpResponse);
    const resumed = appWith({ [subject]: { email: owner.email, name: owner.name, subject } });

    const progress = await progressOf(
      await onboardingRequest(resumed, subject, "", { method: "GET" }),
    );
    expect(progress).toMatchObject({
      status: "in_progress",
      workspace_name: `${owner.name}'s workspace`,
      workspace_named: false,
    });
  });

  it("rejects an invalid Workspace name before creating an account", async () => {
    const app = appWith({});
    for (const workspace_name of ["", "   ", "x".repeat(201), "Acme\u0000Studio"]) {
      const response = await signUp(app, {
        email: owner.email,
        name: owner.name,
        password: owner.password,
        workspace_name,
      });
      expect(response.status).toBe(400);
    }

    const accounts = await systemPoolFor(databaseOf(env())).query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "user"`,
    );
    expect(accounts.rows[0]?.count).toBe("0");
    expect(await sharedWorkspace()).toBeUndefined();
  });

  it("creates one account and one shared Workspace for concurrent first submissions", async () => {
    const app = appWith({});
    const responses = await Promise.all([
      signUp(app, {
        email: owner.email,
        name: owner.name,
        password: owner.password,
        workspace_name: "First Choice",
      }),
      signUp(app, {
        email: "second-owner@onboarding.test",
        name: "Second Owner",
        password: owner.password,
        workspace_name: "Second Choice",
      }),
    ]);
    expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 403]);

    const winner = responses.find((response) => response.status === 200)!;
    const subject = await signedUpSubject(winner);
    const created = await systemPoolFor(databaseOf(env())).query<{ email: string }>(
      `SELECT email FROM "user" WHERE id = $1`,
      [subject],
    );
    const accounts = await systemPoolFor(databaseOf(env())).query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "user"`,
    );
    expect(accounts.rows[0]?.count).toBe("1");

    const app2 = appWith({ [subject]: { email: created.rows[0]!.email, subject } });
    const progress = await progressOf(
      await onboardingRequest(app2, subject, "", { method: "GET" }),
    );
    expect(progress.status).toBe("in_progress");
    expect(["First Choice", "Second Choice"]).toContain(progress.workspace_name);
    expect((await sharedWorkspace())?.name).toBe(progress.workspace_name);
  });

  it("keeps public registration closed while optional onboarding is unfinished", async () => {
    const { app, token } = await bootstrapOwner();
    const status = await app.request("/api/auth/setup-status", { method: "GET" }, env());
    expect(await status.json()).toEqual({ deploymentMode: "selfhost", initialized: true });

    const closed = await signUp(app, {
      email: "stranger@onboarding.test",
      name: "Stranger",
      password: owner.password,
    });
    expect(closed.status).toBe(403);
    await expect(closed.json()).resolves.toMatchObject({ code: "INVITATION_REQUIRED" });

    expect(
      (await progressOf(await onboardingRequest(app, token, "", { method: "GET" }))).status,
    ).toBe("in_progress");
  });

  it("admits an invited member without onboarding progress", async () => {
    const { app, token } = await bootstrapOwner();
    const workspace = await sharedWorkspace();
    const inviteToken = crypto.randomUUID() + crypto.randomUUID();
    const invitedEmail = "invited-editor@onboarding.test";
    const internalOwner = await systemPoolFor(databaseOf(env())).query<{ id: string }>(
      `SELECT id FROM users WHERE installation_owner`,
    );
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO workspace_invitations (org_id, email, role, invited_by, token_hash, expires_at)
       VALUES ($1, $2, 'editor', $3, $4, now() + interval '7 days')`,
      [workspace!.id, invitedEmail, internalOwner.rows[0]!.id, await sha256Hex(inviteToken)],
    );

    const invited = await signUp(
      app,
      { email: invitedEmail, name: "Invited Editor", password: owner.password },
      { "X-Invitation-Token": inviteToken },
    );
    expect(invited.status).toBe(200);
    const subject = await signedUpSubject(invited);
    const memberApp = appWith({
      [subject]: { email: invitedEmail, name: "Invited Editor", subject },
    });

    const denied = await onboardingRequest(memberApp, subject, "", { method: "GET" });
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({
      error: { code: "installation_owner_required" },
    });

    const membership = await systemPoolFor(databaseOf(env())).query<{ role: string }>(
      `SELECT om.role FROM org_members om
       JOIN users u ON u.id = om.user_id
       WHERE u.auth_user_id = $1 AND om.org_id = $2`,
      [subject, workspace!.id],
    );
    expect(membership.rows).toEqual([{ role: "editor" }]);

    const progressRows = await systemPoolFor(databaseOf(env())).query<{ count: string }>(
      "SELECT count(*)::text AS count FROM installation_onboarding",
    );
    expect(progressRows.rows[0]?.count).toBe("1");

    expect(
      (await progressOf(await onboardingRequest(app, token, "", { method: "GET" }))).status,
    ).toBe("in_progress");
  });
});

describe("onboarding save and completion", () => {
  it("completes idempotently without changing a later Settings rename", async () => {
    const { app, token } = await bootstrapOwner();
    const complete = (key: string) =>
      onboardingRequest(app, token, "/complete", {
        headers: { "Idempotency-Key": key },
        method: "POST",
      });

    const completed = await complete(crypto.randomUUID());
    expect(completed.status).toBe(200);
    const completedBody = await progressOf(completed);
    expect(completedBody.status).toBe("completed");
    expect(completedBody.completed_at).not.toBeNull();

    const retried = await complete(crypto.randomUUID());
    expect(retried.status).toBe(200);
    expect((await progressOf(retried)).completed_at).toBe(completedBody.completed_at);

    const workspace = await sharedWorkspace();
    const renamed = await app.request(
      `/api/v1/workspaces/${workspace!.id}`,
      {
        body: JSON.stringify({ name: "Settings Rename" }),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        method: "PATCH",
      },
      env(),
    );
    expect(renamed.status).toBe(200);

    const refused = await onboardingRequest(app, token, "", {
      body: JSON.stringify({ step: "ready" }),
      headers: { "Idempotency-Key": crypto.randomUUID() },
      method: "PATCH",
    });
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toMatchObject({
      error: { code: "onboarding_complete" },
    });

    expect((await sharedWorkspace())?.name).toBe("Settings Rename");
    expect(
      (await progressOf(await onboardingRequest(app, token, "", { method: "GET" }))).workspace_name,
    ).toBe("Settings Rename");
    expect((await progressOf(await complete(crypto.randomUUID()))).status).toBe("completed");
  });

  it("moves onboarding authority with ownership transfer", async () => {
    const { app, token } = await bootstrapOwner();
    const workspace = await sharedWorkspace();
    const successorEmail = "successor@onboarding.test";
    const successorSubject = "successor-subject";
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, 'Successor', $2, TRUE)`,
      [successorSubject, successorEmail],
    );
    const successorId = "10000000-0000-4000-8000-000000009901";
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO users (id, auth_user_id, email, display_name)
       VALUES ($1, $2, $3, 'Successor')`,
      [successorId, successorSubject, successorEmail],
    );
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
      [workspace!.id, successorId],
    );
    await systemPoolFor(databaseOf(env())).query(
      "UPDATE users SET installation_owner = FALSE WHERE installation_owner",
    );
    await systemPoolFor(databaseOf(env())).query(
      "UPDATE users SET installation_owner = TRUE WHERE id = $1",
      [successorId],
    );

    const successorApp = appWith({
      [successorSubject]: { email: successorEmail, name: "Successor", subject: successorSubject },
    });
    const successorProgress = await onboardingRequest(successorApp, successorSubject, "", {
      method: "GET",
    });
    expect(successorProgress.status).toBe(200);
    expect((await progressOf(successorProgress)).status).toBe("in_progress");

    const formerOwner = await onboardingRequest(app, token, "", {
      body: JSON.stringify({ workspace_name: "Former Owner Rename" }),
      headers: { "Idempotency-Key": crypto.randomUUID() },
      method: "PATCH",
    });
    expect(formerOwner.status).toBe(403);
    expect((await sharedWorkspace())?.name).toBe(owner.workspaceName);
  });

  it("reports an upgraded installation as not applicable instead of resuming setup", async () => {
    const subject = "legacy-owner-subject";
    const legacyEmail = "legacy-owner@onboarding.test";
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, 'Legacy Owner', $2, TRUE)`,
      [subject, legacyEmail],
    );
    const legacyId = "10000000-0000-4000-8000-000000009902";
    const workspaceId = "20000000-0000-4000-8000-000000009902";
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO users (id, auth_user_id, email, display_name, installation_owner)
       VALUES ($1, $2, $3, 'Legacy Owner', TRUE)`,
      [legacyId, subject, legacyEmail],
    );
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO organizations (id, name, slug)
       VALUES ($1, 'Legacy Workspace', 'legacy-workspace')`,
      [workspaceId],
    );
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
      [workspaceId, legacyId],
    );

    const app = appWith({ [subject]: { email: legacyEmail, name: "Legacy Owner", subject } });
    const progress = await onboardingRequest(app, subject, "", { method: "GET" });
    expect(progress.status).toBe(200);
    expect(await progressOf(progress)).toMatchObject({
      completed_at: null,
      status: "not_applicable",
      workspace_name: "Legacy Workspace",
      workspace_named: false,
    });

    const completed = await onboardingRequest(app, subject, "/complete", {
      headers: { "Idempotency-Key": crypto.randomUUID() },
      method: "POST",
    });
    expect(completed.status).toBe(409);
    const saved = await onboardingRequest(app, subject, "", {
      body: JSON.stringify({ step: "ready" }),
      headers: { "Idempotency-Key": crypto.randomUUID() },
      method: "PATCH",
    });
    expect(saved.status).toBe(409);
    await expect(saved.json()).resolves.toMatchObject({
      error: { code: "onboarding_not_applicable" },
    });
    expect((await sharedWorkspace())?.name).toBe("Legacy Workspace");
  });

  it("requires authentication for every onboarding route", async () => {
    for (const [method, path] of [
      ["GET", "/api/v1/onboarding"],
      ["PATCH", "/api/v1/onboarding"],
      ["POST", "/api/v1/onboarding/complete"],
    ] as const) {
      const response = await appWith({}).request(
        path,
        {
          ...(method === "GET" ? {} : { body: JSON.stringify({ workspace_name: "No Auth" }) }),
          headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
          method,
        },
        env(),
      );
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe("durable setup progress", () => {
  it("remembers the reached optional screen across a restart after a skip", async () => {
    const { app, token } = await bootstrapOwner();
    const read = async () => progressOf(await onboardingRequest(app, token, "", { method: "GET" }));

    expect((await read()).step).toBe("improvement");

    const advanced = await onboardingRequest(app, token, "", {
      body: JSON.stringify({ step: "ready" }),
      headers: { "Idempotency-Key": crypto.randomUUID() },
      method: "PATCH",
    });
    expect(advanced.status).toBe(200);
    expect(await progressOf(advanced)).toMatchObject({
      step: "ready",
      workspace_name: owner.workspaceName,
    });

    expect((await read()).step).toBe("ready");
    const reporting = await app.request(
      "/api/v1/installation/reporting",
      { headers: { Authorization: `Bearer ${token}` } },
      env(),
    );
    const policy: ReportingRequestedBody = await reporting.json();
    expect(policy.categories.usage.requested).toBe(false);
    expect(policy.categories.diagnostics.requested).toBe(false);
  });

  it("never moves the recorded screen backwards", async () => {
    const { app, token } = await bootstrapOwner();
    const save = (step: string) =>
      onboardingRequest(app, token, "", {
        body: JSON.stringify({ step }),
        headers: { "Idempotency-Key": crypto.randomUUID() },
        method: "PATCH",
      });

    expect(await progressOf(await save("ready"))).toMatchObject({ step: "ready" });
    expect(await progressOf(await save("improvement"))).toMatchObject({ step: "ready" });
  });

  it("refuses an unknown field, an invalid step, and an empty body", async () => {
    const { app, token } = await bootstrapOwner();
    const patch = (body: unknown) =>
      onboardingRequest(app, token, "", {
        body: JSON.stringify(body),
        headers: { "Idempotency-Key": crypto.randomUUID() },
        method: "PATCH",
      });

    expect((await patch({ step: "finish" })).status).toBe(400);
    expect((await patch({ tracker: true })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect(
      (
        await onboardingRequest(app, token, "", {
          body: JSON.stringify({ step: "ready" }),
          method: "PATCH",
        })
      ).status,
    ).toBe(400);
  });
});

describe("recoverable setup-name handoff", () => {
  it("applies a name recorded only as pre-account intent", async () => {
    const app = appWith({});
    const signUpResponse = await signUp(app, {
      email: owner.email,
      name: owner.name,
      password: owner.password,
      workspace_name: owner.workspaceName,
    });
    expect(signUpResponse.status).toBe(200);
    const subject = await signedUpSubject(signUpResponse);

    await systemPoolFor(databaseOf(env())).query("DELETE FROM installation_bootstrap");
    await systemPoolFor(databaseOf(env())).query(
      "UPDATE installation_bootstrap_intent SET auth_user_id = NULL WHERE lower(email) = lower($1)",
      [owner.email],
    );
    const intent = await systemPoolFor(databaseOf(env())).query<{ workspace_name: string | null }>(
      "SELECT workspace_name FROM installation_bootstrap_intent WHERE lower(email) = lower($1)",
      [owner.email],
    );
    expect(intent.rows[0]?.workspace_name).toBe(owner.workspaceName);

    const ownerApp = appWith({
      [subject]: { email: owner.email, name: owner.name, subject },
    });
    const progress = await onboardingRequest(ownerApp, subject, "", { method: "GET" });
    expect(progress.status).toBe(200);
    expect(await progressOf(progress)).toMatchObject({
      status: "in_progress",
      workspace_name: owner.workspaceName,
      workspace_named: true,
    });
    expect((await sharedWorkspace())?.name).toBe(owner.workspaceName);

    const bootstrap = await systemPoolFor(databaseOf(env())).query<{
      workspace_name: string | null;
    }>("SELECT workspace_name FROM installation_bootstrap WHERE auth_user_id = $1", [subject]);
    expect(bootstrap.rows[0]?.workspace_name).toBe(owner.workspaceName);

    const closed = await signUp(app, {
      email: "another-owner@onboarding.test",
      name: "Another",
      password: owner.password,
      workspace_name: "Another Studio",
    });
    expect(closed.status).toBe(403);
  });

  it("discards the intent when the account was definitively not created", async () => {
    const app = appWith({});
    const rejected = await signUp(app, {
      email: "rejected@onboarding.test",
      name: "Rejected",
      password: "x",
      workspace_name: "Never Created",
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(rejected.status).toBeLessThan(500);

    const intent = await systemPoolFor(databaseOf(env())).query(
      "SELECT 1 FROM installation_bootstrap_intent WHERE lower(email) = lower($1)",
      ["rejected@onboarding.test"],
    );
    expect(intent.rows).toHaveLength(0);
  });

  it("never manufactures onboarding for a slow-path upgraded Owner", async () => {
    const subject = "upgraded-slow-path-subject";
    const email = "upgraded-slow@onboarding.test";
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, 'Old Name', $2, TRUE)`,
      [subject, email],
    );
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO users (id, auth_user_id, email, display_name, installation_owner)
       VALUES ($1, $2, $3, 'Stale Name', TRUE)`,
      ["10000000-0000-4000-8000-000000009921", subject, email],
    );
    await systemPoolFor(databaseOf(env())).query(
      `INSERT INTO organizations (id, name, slug)
       VALUES ($1, 'Upgraded Workspace', 'upgraded-slow-path')`,
      ["20000000-0000-4000-8000-000000009921"],
    );
    await systemPoolFor(databaseOf(env())).query(
      "INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')",
      ["20000000-0000-4000-8000-000000009921", "10000000-0000-4000-8000-000000009921"],
    );

    const app = appWith({ [subject]: { email, name: "Changed Name", subject } });
    const progress = await onboardingRequest(app, subject, "", { method: "GET" });

    expect(progress.status).toBe(200);
    expect(await progressOf(progress)).toMatchObject({
      status: "not_applicable",
      workspace_name: "Upgraded Workspace",
    });
    const rows = await systemPoolFor(databaseOf(env())).query(
      "SELECT 1 FROM installation_onboarding WHERE org_id = $1",
      ["20000000-0000-4000-8000-000000009921"],
    );
    expect(rows.rows).toHaveLength(0);
  });
});

describe("onboarding completion and save ordering", () => {
  it("serializes a concurrent save against completion", async () => {
    const { app, token } = await bootstrapOwner();
    const [saved, completed] = await Promise.all([
      onboardingRequest(app, token, "", {
        body: JSON.stringify({ step: "ready" }),
        headers: { "Idempotency-Key": crypto.randomUUID() },
        method: "PATCH",
      }),
      onboardingRequest(app, token, "/complete", {
        headers: { "Idempotency-Key": crypto.randomUUID() },
        method: "POST",
      }),
    ]);

    expect([200, 409]).toContain(saved.status);
    expect(completed.status).toBe(200);
    const progress = await progressOf(await onboardingRequest(app, token, "", { method: "GET" }));
    expect(progress.status).toBe("completed");
    expect(progress.completed_at).not.toBeNull();
  });
});
