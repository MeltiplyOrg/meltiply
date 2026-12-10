import { databaseOf } from "../test-support/bindings";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { createHyperdrivePool } from "@meltiply/database";
import type { JwtIdentity } from "@meltiply/auth";
import type { Hono } from "hono";
import { z } from "zod";

import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import { resolveActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import { systemPoolFor } from "../src/database";
import type { ApiRuntimeEnv, ApiWorkerEnvironment } from "../src/bindings";

const baseSystemConnectionString = integrationDatabaseUrl(
  process.env.MELTIPLY_DATABASE_TEST_URL,
  "system",
);
const adminConnectionString = integrationDatabaseUrl(
  process.env.MELTIPLY_DATABASE_TEST_URL,
  "admin",
  process.env.MELTIPLY_DATABASE_TEST_ADMIN_URL,
);
const schema = "deployment_mode_lifecycle";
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
  "usage_reconciliation_state",
  "org_members",
  "organizations",
  "users",
];

const authSecret = "meltiply-local-auth-secret-32-chars-long";
const setupSecret = crypto.randomUUID() + crypto.randomUUID();
const authOrigin = "https://auth.deployment-mode.test";

beforeAll(async () => {
  for (const connection of [systemConnectionString, adminConnectionString]) {
    const url = new URL(connection);
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/meltiply")
      throw new Error("Deployment-mode tests require the isolated local database.");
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
  await systemPoolFor(databaseOf(systemEnv())).query(
    `TRUNCATE ${truncatedTables.map((table) => `"${table}"`).join(", ")}`,
  );
});

afterAll(async () => {
  await systemPoolFor(databaseOf(systemEnv())).end();
  await adminPool.query(`DROP SCHEMA ${schema} CASCADE`);
  await adminPool.end();
});

interface RecordingMail {
  binding: SendEmail;
  sent: EmailMessageBuilder[];
}

function recordingMailBinding(): RecordingMail {
  const sent: EmailMessageBuilder[] = [];
  const binding: SendEmail = {
    send: async (payload: EmailMessage | EmailMessageBuilder) => {
      if (!("subject" in payload)) {
        throw new Error("expected a structured email builder");
      }
      sent.push(payload);
      return { messageId: `test-msg-${sent.length}` };
    },
  };
  return { binding, sent };
}

function cloudEnv(mail: RecordingMail): ApiRuntimeEnv {
  return {
    ALLOWED_ORIGINS: authOrigin,
    APP_URL: authOrigin,
    BETTER_AUTH_SECRET: authSecret,
    DB_AUTHENTICATED: { connectionString: systemConnectionString } as Hyperdrive,
    DB_SYSTEM: { connectionString: systemConnectionString } as Hyperdrive,
    DEPLOYMENT_MODE: "cloud",
    ENVIRONMENT: "test",
    MAIL: mail.binding,
    MAIL_FROM_ADDRESS: "no-reply@meltiply.test",
    MAIL_FROM_NAME: "Meltiply Test",
    VERSION: "1.0.0-target.0",
  } satisfies ApiRuntimeEnv;
}

function selfhostEnv(mail: RecordingMail): ApiRuntimeEnv {
  return {
    ...cloudEnv(mail),
    AUTH_SETUP_SECRET: setupSecret,
    DEPLOYMENT_MODE: "selfhost",
  } satisfies ApiRuntimeEnv;
}

function systemEnv(): ApiRuntimeEnv {
  return {
    ALLOWED_ORIGINS: authOrigin,
    APP_URL: authOrigin,
    DB_AUTHENTICATED: { connectionString: systemConnectionString } as Hyperdrive,
    DB_SYSTEM: { connectionString: systemConnectionString } as Hyperdrive,
    ENVIRONMENT: "test",
    VERSION: "1.0.0-target.0",
  } satisfies ApiRuntimeEnv;
}

function app() {
  return createApiApp({
    authRateLimiter: async () => ({ status: "ok" }),
  });
}

interface CloudSignUpBody {
  email: string;
  name: string;
  password: string;
  workspace_name?: string;
}

function signUp(
  application: Hono<ApiWorkerEnvironment>,
  env: ApiRuntimeEnv,
  body: CloudSignUpBody,
) {
  return application.request(
    "/api/auth/sign-up/email",
    {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    },
    env,
  );
}

const signedUpResponseSchema = z.object({ user: z.object({ id: z.string() }) });
const duplicateSignUpSchema = z.object({ token: z.null(), user: z.object({ id: z.string() }) });

async function signedUpSubject(response: Response): Promise<string> {
  const parsed = signedUpResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error("sign-up must return a user id");
  }
  return parsed.data.user.id;
}

async function markVerified(subject: string): Promise<void> {
  await systemPoolFor(databaseOf(systemEnv())).query(
    `UPDATE "user" SET "emailVerified" = TRUE WHERE id = $1`,
    [subject],
  );
}

function actorRequest(): Request {
  return new Request("https://api.deployment-mode.test/api/v1/users/me");
}

describe("cloud deployment mode", () => {
  it("reports cloud mode from setup-status without a setup secret", async () => {
    const env = cloudEnv(recordingMailBinding());
    const status = await app().request("/api/auth/setup-status", { method: "GET" }, env);
    expect(status.status).toBe(200);
    await expect(status.json()).resolves.toEqual({
      deploymentMode: "cloud",
      initialized: false,
    });
  });

  it("keeps selfhost mode on the setup-status contract", async () => {
    const env = selfhostEnv(recordingMailBinding());
    const status = await app().request("/api/auth/setup-status", { method: "GET" }, env);
    expect(status.status).toBe(200);
    await expect(status.json()).resolves.toEqual({
      deploymentMode: "selfhost",
      initialized: false,
    });
  });

  it("allows public sign-up and provisions one isolated workspace per verified user, idempotently", async () => {
    const mail = recordingMailBinding();
    const env = cloudEnv(mail);
    const application = app();

    const firstResponse = await signUp(application, env, {
      email: "cloud-one@example.test",
      name: "Cloud One",
      password: "correct horse battery staple",
      workspace_name: "Cloud One Studio",
    });
    expect(firstResponse.status).toBe(200);
    const firstSubject = await signedUpSubject(firstResponse);

    const secondResponse = await signUp(application, env, {
      email: "cloud-two@example.test",
      name: "Cloud Two",
      password: "correct horse battery staple",
    });
    expect(secondResponse.status).toBe(200);
    const secondSubject = await signedUpSubject(secondResponse);
    expect(mail.sent.length).toBeGreaterThanOrEqual(2);

    const status = await app().request("/api/auth/setup-status", { method: "GET" }, env);
    await expect(status.json()).resolves.toEqual({
      deploymentMode: "cloud",
      initialized: true,
    });

    const database = databaseOf(env);
    const unverified: JwtIdentity = {
      email: "cloud-one@example.test",
      emailVerified: false,
      name: "Cloud One",
      subject: firstSubject,
    };
    await expect(
      resolveActor(database, unverified, actorRequest(), "cloud-test", env),
    ).rejects.toMatchObject({ code: "email_verification_required", status: 403 });

    const organizations = () =>
      systemPoolFor(databaseOf(systemEnv())).query<{ count: string }>(
        "SELECT count(*)::text AS count FROM organizations",
      );
    expect((await organizations()).rows[0]?.count).toBe("0");

    await markVerified(firstSubject);
    await markVerified(secondSubject);

    const firstIdentity: JwtIdentity = {
      email: "cloud-one@example.test",
      emailVerified: true,
      name: "Cloud One",
      subject: firstSubject,
    };
    const first = await resolveActor(database, firstIdentity, actorRequest(), "cloud-test", env);
    expect(first.workspace.name).toBe("Cloud One Studio");
    expect(first.role).toBe("admin");
    expect(first.isInstallationOwner).toBe(false);

    const retried = await resolveActor(database, firstIdentity, actorRequest(), "cloud-test", env);
    expect(retried.workspace.id).toBe(first.workspace.id);

    const secondIdentity: JwtIdentity = {
      email: "cloud-two@example.test",
      emailVerified: true,
      name: "Cloud Two",
      subject: secondSubject,
    };
    const [concurrentA, concurrentB] = await Promise.all([
      resolveActor(database, secondIdentity, actorRequest(), "cloud-test", env),
      resolveActor(database, secondIdentity, actorRequest(), "cloud-test", env),
    ]);
    expect(concurrentA.workspace.id).toBe(concurrentB.workspace.id);
    expect(concurrentA.workspace.id).not.toBe(first.workspace.id);
    expect(concurrentA.workspace.name).toBe("Cloud Two's workspace");

    const pool = systemPoolFor(databaseOf(systemEnv()));
    const workspaceRows = await pool.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM organizations ORDER BY created_at, id",
    );
    expect(workspaceRows.rows.map((row) => row.slug).sort()).toEqual(
      [
        `workspace-${first.userId.replaceAll("-", "")}`,
        `workspace-${concurrentA.userId.replaceAll("-", "")}`,
      ].sort(),
    );
    expect(workspaceRows.rows).toHaveLength(2);

    const crossMemberships = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM org_members om
       WHERE (om.org_id = $1 AND om.user_id <> $2)
          OR (om.org_id = $3 AND om.user_id <> $4)`,
      [first.workspace.id, first.userId, concurrentA.workspace.id, concurrentA.userId],
    );
    expect(crossMemberships.rows[0]?.count).toBe("0");

    const owners = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE installation_owner",
    );
    expect(owners.rows[0]?.count).toBe("0");
  });

  it("rejects a supplied but invalid invitation token in cloud mode", async () => {
    const env = cloudEnv(recordingMailBinding());
    const rejected = await app().request(
      "/api/auth/sign-up/email",
      {
        body: JSON.stringify({
          email: "cloud-invited@example.test",
          name: "Cloud Invited",
          password: "correct horse battery staple",
        }),
        headers: {
          "Content-Type": "application/json",
          "X-Invitation-Token": "not-a-real-invitation-token",
        },
        method: "POST",
      },
      env,
    );
    expect(rejected.status).toBe(403);
    await expect(rejected.json()).resolves.toMatchObject({ code: "INVITATION_INVALID" });
    const accounts = await systemPoolFor(databaseOf(systemEnv())).query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "user"`,
    );
    expect(accounts.rows[0]?.count).toBe("0");
  });

  it("answers a duplicate cloud sign-up like a fresh one instead of revealing the account", async () => {
    const env = cloudEnv(recordingMailBinding());
    const application = app();
    const first = await signUp(application, env, {
      email: "cloud-duplicate@example.test",
      name: "Cloud Duplicate",
      password: "correct horse battery staple",
      workspace_name: "Original Studio",
    });
    expect(first.status).toBe(200);
    const firstSubject = await signedUpSubject(first);

    const second = await signUp(application, env, {
      email: "cloud-duplicate@example.test",
      name: "Cloud Duplicate",
      password: "correct horse battery staple",
      workspace_name: "Attacker Studio",
    });
    expect(second.status).toBe(200);
    const secondBody = duplicateSignUpSchema.parse(await second.json());
    expect(secondBody.token).toBeNull();
    expect(secondBody.user.id).toBeTypeOf("string");

    const pool = systemPoolFor(databaseOf(systemEnv()));
    const accounts = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "user" WHERE email = $1`,
      ["cloud-duplicate@example.test"],
    );
    expect(accounts.rows[0]?.count).toBe("1");

    await markVerified(secondBody.user.id);
    const third = await signUp(application, env, {
      email: "cloud-duplicate@example.test",
      name: "Cloud Duplicate",
      password: "correct horse battery staple",
    });
    expect(third.status).toBe(200);
    const thirdBody = duplicateSignUpSchema.parse(await third.json());
    expect(thirdBody.token).toBeNull();
    expect(thirdBody.user.id).toBeTypeOf("string");
    expect(thirdBody.user.id).not.toBe(secondBody.user.id);

    const accountsAfter = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "user" WHERE email = $1`,
      ["cloud-duplicate@example.test"],
    );
    expect(accountsAfter.rows[0]?.count).toBe("1");
    // Duplicate attempts never write bootstrap state: the genuine first
    // sign-up kept its name, and the replacement subject has no row at all.
    const replacementBootstrap = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM installation_bootstrap WHERE auth_user_id = $1`,
      [secondBody.user.id],
    );
    expect(replacementBootstrap.rows[0]?.count).toBe("0");
    const originalBootstrap = await pool.query<{ workspace_name: string | null }>(
      "SELECT workspace_name FROM installation_bootstrap WHERE auth_user_id = $1",
      [firstSubject],
    );
    expect(originalBootstrap.rows[0]?.workspace_name).toBe("Original Studio");
  });

  async function signUpVerified(
    application: ReturnType<typeof app>,
    env: ReturnType<typeof cloudEnv>,
    body: { email: string; name: string },
  ): Promise<{ identity: JwtIdentity; subject: string }> {
    const response = await signUp(application, env, {
      ...body,
      password: "correct horse battery staple",
    });
    expect(response.status).toBe(200);
    const subject = await signedUpSubject(response);
    await markVerified(subject);
    return {
      identity: { email: body.email, emailVerified: true, name: body.name, subject },
      subject,
    };
  }

  async function inviteToWorkspace(
    orgId: string,
    invitedEmail: string,
    invitedByAuthUserId: string,
    role: string,
  ): Promise<void> {
    const pool = systemPoolFor(databaseOf(systemEnv()));
    const inviter = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE auth_user_id = $1",
      [invitedByAuthUserId],
    );
    await pool.query(
      `INSERT INTO workspace_invitations (org_id, email, role, invited_by, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + INTERVAL '1 day')`,
      [orgId, invitedEmail, role, inviter.rows[0]!.id, `test-hash-${invitedEmail}`],
    );
  }

  it("resolves an invited first-time cloud user to their personal workspace by default", async () => {
    const env = cloudEnv(recordingMailBinding());
    const application = app();
    const database = databaseOf(env);

    const inviter = await signUpVerified(application, env, {
      email: "cloud-inviter@example.test",
      name: "Cloud Inviter",
    });
    const inviterActor = await resolveActor(database, inviter.identity, actorRequest(), "t", env);

    const invitee = await signUpVerified(application, env, {
      email: "cloud-invited-first@example.test",
      name: "Cloud Invited First",
    });
    await inviteToWorkspace(
      inviterActor.workspace.id,
      invitee.identity.email,
      inviter.subject,
      "viewer",
    );

    const actor = await resolveActor(database, invitee.identity, actorRequest(), "t", env);
    expect(actor.workspace.id).not.toBe(inviterActor.workspace.id);
    expect(actor.workspace.slug).toBe(`workspace-${actor.userId.replaceAll("-", "")}`);
    expect(actor.role).toBe("admin");

    const pool = systemPoolFor(databaseOf(systemEnv()));
    const memberships = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM org_members
       WHERE org_id = $1 AND user_id = $2`,
      [inviterActor.workspace.id, actor.userId],
    );
    expect(memberships.rows[0]?.count).toBe("1");
    const invitation = await pool.query<{ accepted_at: Date | null }>(
      "SELECT accepted_at FROM workspace_invitations WHERE org_id = $1",
      [inviterActor.workspace.id],
    );
    expect(invitation.rows[0]?.accepted_at).not.toBeNull();

    const selected = await resolveActor(
      database,
      invitee.identity,
      new Request("https://api.deployment-mode.test/api/v1/users/me", {
        headers: { "x-workspace-id": inviterActor.workspace.id },
      }),
      "t",
      env,
    );
    expect(selected.workspace.id).toBe(inviterActor.workspace.id);
    expect(selected.role).toBe("viewer");
  });

  it("provisions the personal workspace even when invitation auto-accept hits the seat limit", async () => {
    const env = cloudEnv(recordingMailBinding());
    const application = app();
    const database = databaseOf(env);

    const inviter = await signUpVerified(application, env, {
      email: "cloud-seat-inviter@example.test",
      name: "Cloud Seat Inviter",
    });
    const inviterActor = await resolveActor(database, inviter.identity, actorRequest(), "t", env);

    const pool = systemPoolFor(databaseOf(systemEnv()));
    for (let seat = 0; seat < 9; seat += 1) {
      const authId = `auth-seat-filler-${seat}`;
      await pool.query(
        `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, TRUE)`,
        [authId, `Seat Filler ${seat}`, `seat-filler-${seat}@example.test`],
      );
      const member = await pool.query<{ id: string }>(
        `INSERT INTO users (auth_user_id, email, display_name) VALUES ($1, $2, $3) RETURNING id`,
        [authId, `seat-filler-${seat}@example.test`, `Seat Filler ${seat}`],
      );
      await pool.query(
        "INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'editor')",
        [inviterActor.workspace.id, member.rows[0]!.id],
      );
    }

    const invitee = await signUpVerified(application, env, {
      email: "cloud-seat-invited@example.test",
      name: "Cloud Seat Invited",
    });
    await inviteToWorkspace(
      inviterActor.workspace.id,
      invitee.identity.email,
      inviter.subject,
      "editor",
    );

    const actor = await resolveActor(database, invitee.identity, actorRequest(), "t", env);
    expect(actor.workspace.slug).toBe(`workspace-${actor.userId.replaceAll("-", "")}`);

    const invitation = await pool.query<{ accepted_at: Date | null }>(
      "SELECT accepted_at FROM workspace_invitations WHERE org_id = $1",
      [inviterActor.workspace.id],
    );
    expect(invitation.rows[0]?.accepted_at).toBeNull();
    const memberships = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM org_members
       WHERE org_id = $1 AND user_id = $2`,
      [inviterActor.workspace.id, actor.userId],
    );
    expect(memberships.rows[0]?.count).toBe("0");
  });

  function selfhostSignUp(
    application: ReturnType<typeof app>,
    env: ReturnType<typeof selfhostEnv>,
    body: CloudSignUpBody,
    headers: Record<string, string> = {},
  ) {
    return application.request(
      "/api/auth/sign-up/email",
      {
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json", ...headers },
        method: "POST",
      },
      env,
    );
  }

  async function bootstrapSelfhostOwner(
    application: ReturnType<typeof app>,
    env: ReturnType<typeof selfhostEnv>,
    body: { email: string; name: string; workspace_name?: string },
  ): Promise<JwtIdentity> {
    const response = await selfhostSignUp(
      application,
      env,
      { ...body, password: "correct horse battery staple" },
      { "X-Setup-Secret": setupSecret },
    );
    expect(response.status).toBe(200);
    const subject = await signedUpSubject(response);
    return { email: body.email, emailVerified: true, name: body.name, subject };
  }

  it("gives the selfhost first user a personal workspace and installation ownership", async () => {
    const env = selfhostEnv(recordingMailBinding());
    const application = app();
    const ownerIdentity = await bootstrapSelfhostOwner(application, env, {
      email: "selfhost-owner@example.test",
      name: "Selfhost Owner",
      workspace_name: "Selfhost Studio",
    });
    const actor = await resolveActor(databaseOf(env), ownerIdentity, actorRequest(), "t", env);
    expect(actor.workspace.name).toBe("Selfhost Studio");
    expect(actor.workspace.slug).toBe(`workspace-${actor.userId.replaceAll("-", "")}`);
    expect(actor.isInstallationOwner).toBe(true);
    expect(actor.role).toBe("admin");

    const pool = systemPoolFor(databaseOf(systemEnv()));
    const owners = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE installation_owner",
    );
    expect(owners.rows[0]?.count).toBe("1");
  });

  it("selfhost invitee joins the inviter workspace and can list and select both workspaces", async () => {
    const env = selfhostEnv(recordingMailBinding());
    const application = app();
    const database = databaseOf(env);
    const ownerIdentity = await bootstrapSelfhostOwner(application, env, {
      email: "selfhost-host@example.test",
      name: "Selfhost Host",
    });
    const ownerActor = await resolveActor(database, ownerIdentity, actorRequest(), "t", env);

    // Invite-only by default: a second sign-up without a token is refused.
    const refused = await selfhostSignUp(application, env, {
      email: "selfhost-invited@example.test",
      name: "Selfhost Invited",
      password: "correct horse battery staple",
    });
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({ code: "INVITATION_REQUIRED" });

    // The operator may open sign-up; the same request then succeeds.
    const opened = await selfhostSignUp(
      application,
      { ...env, ALLOW_PUBLIC_SIGN_UP: "true" },
      {
        email: "selfhost-invited@example.test",
        name: "Selfhost Invited",
        password: "correct horse battery staple",
      },
    );
    expect(opened.status).toBe(200);
    const inviteeSubject = await signedUpSubject(opened);
    const inviteeIdentity: JwtIdentity = {
      email: "selfhost-invited@example.test",
      emailVerified: true,
      name: "Selfhost Invited",
      subject: inviteeSubject,
    };

    await inviteToWorkspace(
      ownerActor.workspace.id,
      inviteeIdentity.email,
      ownerIdentity.subject,
      "viewer",
    );
    const actor = await resolveActor(database, inviteeIdentity, actorRequest(), "t", env);
    expect(actor.workspace.slug).toBe(`workspace-${actor.userId.replaceAll("-", "")}`);

    const selected = await resolveActor(
      database,
      inviteeIdentity,
      new Request("https://api.deployment-mode.test/api/v1/users/me", {
        headers: { "x-workspace-id": ownerActor.workspace.id },
      }),
      "t",
      env,
    );
    expect(selected.workspace.id).toBe(ownerActor.workspace.id);
    expect(selected.role).toBe("viewer");

    const listApp = createApiApp({
      resolveActor: (environment, identity, request, requestId) =>
        resolveActor(databaseOf(environment), identity, request, requestId, environment),
      verifyJwtToken: async () => inviteeIdentity,
    });
    const listed = await listApp.request(
      "/api/v1/workspaces",
      { headers: { Authorization: "Bearer test" }, method: "GET" },
      env,
    );
    expect(listed.status).toBe(200);
    const body = z
      .object({
        workspaces: z.array(
          z.object({
            id: z.string(),
            is_personal: z.boolean(),
            role: z.string(),
            slug: z.string(),
          }),
        ),
      })
      .parse(await listed.json());
    expect(body.workspaces).toHaveLength(2);
    const personal = body.workspaces.find((workspace) => workspace.is_personal);
    expect(personal?.slug).toBe(`workspace-${actor.userId.replaceAll("-", "")}`);
    expect(personal?.role).toBe("admin");
    const host = body.workspaces.find((workspace) => workspace.id === ownerActor.workspace.id);
    expect(host?.role).toBe("viewer");
    expect(host?.is_personal).toBe(false);
  });

  it("keeps pre-unification selfhost members on their original workspace", async () => {
    const env = selfhostEnv(recordingMailBinding());
    const pool = systemPoolFor(databaseOf(systemEnv()));
    const legacyOrgId = "20000000-0000-4000-8000-000000000701";
    const legacyOwnerId = "10000000-0000-4000-8000-000000000701";
    const legacyMemberId = "10000000-0000-4000-8000-000000000702";
    await pool.query(
      `INSERT INTO users (id, auth_user_id, email, display_name, installation_owner)
       VALUES ($1, 'legacy-owner-auth', 'legacy-owner@example.test', 'Legacy Owner', TRUE),
              ($2, 'legacy-member-auth', 'legacy-member@example.test', 'Legacy Member', FALSE)`,
      [legacyOwnerId, legacyMemberId],
    );
    await pool.query(
      "INSERT INTO organizations (id, name, slug) VALUES ($1, 'Legacy Studio', 'legacy-studio')",
      [legacyOrgId],
    );
    await pool.query(
      `INSERT INTO org_members (org_id, user_id, role, created_at)
       VALUES ($1, $2, 'admin', '2024-01-01T00:00:00Z'),
              ($1, $3, 'editor', '2024-01-02T00:00:00Z')`,
      [legacyOrgId, legacyOwnerId, legacyMemberId],
    );

    const memberIdentity: JwtIdentity = {
      email: "legacy-member@example.test",
      emailVerified: true,
      name: "Legacy Member",
      subject: "legacy-member-auth",
    };
    const database = databaseOf(env);
    const actor = await resolveActor(database, memberIdentity, actorRequest(), "t", env);
    expect(actor.workspace.id).toBe(legacyOrgId);

    // Identity drift takes the provisioning path and creates a personal
    // workspace, but the older membership still wins by default.
    const drifted: JwtIdentity = { ...memberIdentity, name: "Renamed Member" };
    const driftedActor = await resolveActor(database, drifted, actorRequest(), "t", env);
    expect(driftedActor.workspace.id).toBe(legacyOrgId);
    const personal = await pool.query<{ id: string }>(
      "SELECT id FROM organizations WHERE slug = $1",
      [`workspace-${legacyMemberId.replaceAll("-", "")}`],
    );
    expect(personal.rows[0]?.id).toBeTypeOf("string");
    expect(personal.rows[0]?.id).not.toBe(legacyOrgId);
  });
});
