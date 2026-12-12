import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import { StorageUnavailableError } from "@meltiply/domain";
import type { JwtIdentity } from "@meltiply/auth";
import type { Queryable } from "@meltiply/database";
import { ProviderRegistry } from "@meltiply/providers";
import { createStorageServiceTest } from "@meltiply/storage";
import { Effect } from "effect";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { createApiApp } from "../src/app";
import { createBoundAssetApiService } from "../test-support/asset-service";
import type { ResolvedActor } from "../src/actor-types";
import type { ApiRuntimeEnv, ApiWorkerEnvironment } from "../src/bindings";
import { createCoreApiService } from "../src/core-service";
import { withSystemTransactionEffect } from "../src/database";
import { createPostApiService } from "../src/post-service";
import { tokenCipherFor } from "../src/token-credentials";
import { runnerFor } from "../test-support/bindings";
import { storageShapeFromLayer } from "../test-support/fakes";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) {
  throw new Error("MELTIPLY_DATABASE_TEST_URL is required for PostgreSQL integration suites");
}

const baseEnv = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  DB_AUTHENTICATED: { connectionString } as Hyperdrive,
  DB_SYSTEM: {
    connectionString: integrationDatabaseUrl(process.env.MELTIPLY_DATABASE_TEST_URL, "system"),
  } as Hyperdrive,
  ENVIRONMENT: "test",
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_PRODUCT_PRO_ID: "prod_pro_1",
  POLAR_PRODUCT_TEAM_ID: "prod_team_1",
  POLAR_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 9).toString("base64")}`,
  TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  VERSION: "private-data-test",
} satisfies ApiRuntimeEnv;
const cloudEnv = { ...baseEnv, DEPLOYMENT_MODE: "cloud" } satisfies ApiRuntimeEnv;
const selfhostEnv = { ...baseEnv, DEPLOYMENT_MODE: "selfhost" } satisfies ApiRuntimeEnv;

const runBound = runnerFor(baseEnv);

const revokedTokens: string[] = [];
let revokeShouldFail = false;
let duringRevoke: (() => Promise<void>) | undefined;
const fakeRegistry = new ProviderRegistry();
fakeRegistry.register("threads", {
  capability: {
    accepted_mime_types: ["text/plain"],
    analytics: false,
    asset_types: [],
    comments: false,
    connect_available: true,
    max_caption_length: 500,
    max_file_size: null,
    max_hashtags: null,
    max_media_count: 20,
    max_video_duration_sec: null,
    min_media_count: 0,
    multi_asset_types: ["image", "video"],
    notes: [],
    platform: "threads",
    publish: false,
    reply: false,
  },
  authorizationUrl: (input) =>
    `https://example.invalid/oauth?redirect_uri=${encodeURIComponent(input.redirectUri ?? "")}`,
  exchangeAuthorizationCode: async () => ({
    accessToken: "provider-access-token",
    account: { displayName: "Creator", id: "provider-user-1" },
    expiresAt: "2026-08-01T00:00:00.000Z",
    refreshToken: "provider-refresh-token",
    scopes: ["publish"],
  }),
  transferModes: [],
  revoke: async (accessToken) => {
    if (revokeShouldFail) throw new Error("provider revoke unavailable");
    revokedTokens.push(accessToken);
    await duringRevoke?.();
  },
});

const deletedKeys: string[] = [];
let storageShouldFail = false;
const storageLayer = createStorageServiceTest({
  delete: (key) =>
    storageShouldFail
      ? Effect.fail(new StorageUnavailableError({ message: "storage unavailable" }))
      : Effect.sync(() => {
          deletedKeys.push(key);
        }),
});

interface PolarCall {
  readonly method: string;
  readonly url: string;
}
const polarCalls: PolarCall[] = [];
let polarShouldFail = false;
let polarRefusal: string | undefined;
async function fakePolarFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  const url = String(input);
  polarCalls.push({ method: init?.method ?? "GET", url });
  if (url.includes("/v1/subscriptions/")) {
    if (polarShouldFail) return new Response("boom", { status: 500 });
    if (polarRefusal) return Response.json({ error: polarRefusal }, { status: 403 });
    return new Response(JSON.stringify({ id: "sub_test", status: "canceled" }), {
      headers: { "Content-Type": "application/json" },
      status: 200,
    });
  }
  return new Response("unexpected url", { status: 500 });
}

const capabilities = new ProviderRegistry().capabilities();
const assetService = createBoundAssetApiService({
  storageService: storageShapeFromLayer(createStorageServiceTest()),
});
const coreService = createCoreApiService(capabilities);
const postService = createPostApiService(capabilities);

let currentActor: ResolvedActor | undefined;
const identity: JwtIdentity = {
  email: "owner@meltiply.local",
  emailVerified: true,
  name: "Owner",
  subject: "auth-owner",
};
const app: Hono<ApiWorkerEnvironment> = createApiApp({
  assetService,
  coreService,
  polarFetch: fakePolarFetch,
  postService,
  providerRegistry: fakeRegistry,
  resolveActor: async () => {
    if (!currentActor) throw new Error("no actor seeded");
    return currentActor;
  },
  storageServiceLayer: storageLayer,
  verifyJwtToken: async () => identity,
});

function systemTransaction<T>(operation: (client: Queryable) => Promise<T>): Promise<T> {
  return runBound(
    withSystemTransactionEffect((client) =>
      Effect.promise(() =>
        operation({
          query: (text, values) => runBound(client.query(text, values)),
        }),
      ),
    ),
  );
}

interface SeededUser {
  readonly authId: string;
  readonly email: string;
  readonly id: string;
}

interface SeededWorkspace {
  readonly assetId: string;
  readonly brandProfileId: string;
  readonly id: string;
  readonly objectKey: string;
  readonly platformAccountId: string;
  readonly postId: string;
  readonly slug: string;
  readonly thumbKey: string;
}

let seedCounter = 0;
async function seedUser(installationOwner = false): Promise<SeededUser> {
  seedCounter += 1;
  const id = crypto.randomUUID();
  const authId = `auth-user-${id}`;
  const email = `user-${id}@meltiply.local`;
  await systemTransaction(async (client) => {
    await client.query(
      `INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, TRUE)`,
      [authId, `User ${seedCounter}`, email],
    );
    await client.query(
      `INSERT INTO users (id, auth_user_id, email, display_name, installation_owner)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, authId, email, `User ${seedCounter}`, installationOwner],
    );
    await client.query(
      `INSERT INTO "session" (id, "expiresAt", token, "userId")
       VALUES ($1, now() + interval '1 day', $2, $3)`,
      [`session-${id}`, `token-${id}`, authId],
    );
  });
  return { authId, email, id };
}

async function seedWorkspace(
  owner: SeededUser,
  options: { readonly personal?: boolean; readonly role?: string; readonly withContent?: boolean } = {},
): Promise<SeededWorkspace> {
  const id = crypto.randomUUID();
  const slug = options.personal ? `workspace-${owner.id.replaceAll("-", "")}` : `ws-${id.slice(0, 8)}`;
  const brandProfileId = crypto.randomUUID();
  const assetId = crypto.randomUUID();
  const platformAccountId = crypto.randomUUID();
  const postId = crypto.randomUUID();
  const objectKey = `media/${id}/original.bin`;
  const thumbKey = `media/${id}/thumb.bin`;
  const role = options.role ?? "admin";
  await systemTransaction(async (client) => {
    if (options.personal) {
      await client.query("DELETE FROM organizations WHERE slug = $1", [slug]);
    }
    await client.query(
      "INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)",
      [id, `Workspace ${slug}`, slug],
    );
    await client.query(
      "INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)",
      [id, owner.id, role],
    );
    await client.query(
      "INSERT INTO brand_profiles (id, org_id, name, color) VALUES ($1, $2, $3, '#1d4ed8')",
      [brandProfileId, id, `Brand ${slug}`],
    );
    await client.query(
      `INSERT INTO workspace_entitlements (org_id, polar_subscription_id, polar_customer_id)
       VALUES ($1, $2, 'cus_test_1') ON CONFLICT (org_id) DO NOTHING`,
      [id, `sub_${id.slice(0, 8)}`],
    );
    if (options.withContent) {
      const cipher = tokenCipherFor(baseEnv);
      const encrypted = await cipher.encrypt("threads-access-token-plain");
      await client.query(
        `INSERT INTO platform_accounts
           (id, org_id, brand_profile_id, platform, platform_user_id, display_name, access_token, refresh_token, scopes)
         VALUES ($1, $2, $3, 'threads', $6, 'Creator', $4, $5, ARRAY['publish'])`,
        [platformAccountId, id, brandProfileId, encrypted, encrypted, `threads-user-${id.slice(0, 12)}`],
      );
      await client.query(
        `INSERT INTO assets (id, org_id, brand_profile_id, title, mime_type, file_size)
         VALUES ($1, $2, $3, 'Launch', 'video/mp4', 2048)`,
        [assetId, id, brandProfileId],
      );
      await client.query(
        `INSERT INTO asset_objects (id, org_id, asset_id, brand_profile_id, kind, r2_key, status)
         VALUES ($1, $2, $3, $4, 'original', $5, 'ready')`,
        [crypto.randomUUID(), id, assetId, brandProfileId, objectKey],
      );
      await client.query(
        `INSERT INTO asset_objects (id, org_id, asset_id, brand_profile_id, kind, r2_key, status)
         VALUES ($1, $2, $3, $4, 'thumbnail', $5, 'ready')`,
        [crypto.randomUUID(), id, assetId, brandProfileId, thumbKey],
      );
      await client.query(
        `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
         VALUES ($1, $2, $3, 'Hello', 'Post body', 'active')`,
        [postId, id, brandProfileId],
      );
      await client.query(
        `INSERT INTO distributions (id, org_id, brand_profile_id, post_id, platform_account_id, platform, status)
         VALUES ($1, $2, $3, $4, $5, 'threads', 'queued')`,
        [crypto.randomUUID(), id, brandProfileId, postId, platformAccountId],
      );
    }
  });
  return { assetId, brandProfileId, id, objectKey, platformAccountId, postId, slug, thumbKey };
}

async function addMember(orgId: string, userId: string, role: string): Promise<void> {
  await systemTransaction(async (client) => {
    await client.query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)", [
      orgId,
      userId,
      role,
    ]);
  });
}

async function withInstallationOwner(run: (owner: SeededUser) => Promise<void>): Promise<void> {
  const previousOwnerId = await systemTransaction(async (client) => {
    const existing = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE installation_owner = TRUE LIMIT 1",
    );
    await client.query("UPDATE users SET installation_owner = FALSE WHERE installation_owner = TRUE");
    return existing.rows[0]?.id ?? null;
  });
  try {
    await run(await seedUser(true));
  } finally {
    await systemTransaction(async (client) => {
      await client.query("UPDATE users SET installation_owner = FALSE WHERE installation_owner = TRUE");
      if (previousOwnerId !== null) {
        await client.query("UPDATE users SET installation_owner = TRUE WHERE id = $1", [
          previousOwnerId,
        ]);
      }
    });
  }
}

function actorFor(
  user: SeededUser,
  workspace: SeededWorkspace,
  options: { readonly installationOwner?: boolean; readonly role?: "admin" | "viewer" } = {},
): ResolvedActor {
  return {
    authUserId: user.authId,
    claims: {
      organizationId: workspace.id,
      organizationRole: options.role ?? "admin",
      subject: user.authId,
      userId: user.id,
    },
    displayName: "Owner",
    email: user.email,
    isInstallationOwner: options.installationOwner ?? false,
    role: options.role ?? "admin",
    userId: user.id,
    workspace: { id: workspace.id, name: `Workspace ${workspace.slug}`, slug: workspace.slug },
  };
}

async function api(
  path: string,
  env: ApiRuntimeEnv,
  init: { body?: unknown; method?: string } = {},
) {
  const response = await app.request(
    path,
    {
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      headers: {
        Authorization: "Bearer private-data.jwt",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      method: init.method ?? "GET",
    },
    env,
  );
  return {
    body: await response.json().catch(() => null),
    headers: response.headers,
    status: response.status,
  };
}


const deletionJobBodySchema = z
  .object({
    last_error_code: z.string().nullable().optional(),
    scope: z.string().optional(),
    status: z.string().optional(),
    steps: z
      .object({
        database_deleted: z.boolean(),
        media_purged: z.boolean(),
        oauth_revoked: z.boolean(),
        polar_revoked: z.boolean(),
      })
      .optional(),
    error: z.object({ code: z.string() }).optional(),
  })
  .passthrough();

const workspaceExportBodySchema = z
  .object({
    assets: z.array(z.unknown()),
    distributions: z.array(z.unknown()),
    entitlements: z.object({
      limits: z.object({ connected_accounts: z.number() }).passthrough(),
    }).passthrough(),
    members: z.array(z.unknown()),
    platform_accounts: z.array(z.record(z.string(), z.unknown())),
    posts: z.array(z.unknown()),
    workspace: z.object({ slug: z.string() }).passthrough(),
  })
  .passthrough();

async function pollJob(
  path: string,
  env: ApiRuntimeEnv,
): Promise<Awaited<ReturnType<typeof api>>> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const result = await api(path, env);
    const status = deletionJobBodySchema.parse(result.body).status;
    if (status === "completed" || status === "failed") {
      return result;
    }
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  throw new Error(`deletion job did not settle: ${path}`);
}

async function rowCount(sql: string, values: unknown[]): Promise<number> {
  return systemTransaction(async (client) => {
    const result = await client.query<{ count: number }>(sql, values);
    return result.rows[0]?.count ?? 0;
  });
}

async function resetFakes(): Promise<void> {
  revokedTokens.length = 0;
  deletedKeys.length = 0;
  polarCalls.length = 0;
  revokeShouldFail = false;
  duringRevoke = undefined;
  storageShouldFail = false;
  polarShouldFail = false;
  polarRefusal = undefined;
}

describe("workspace data export and deletion with PostgreSQL", () => {
  beforeAll(async () => {
    await resetFakes();
  });

  afterAll(async () => {
    await systemTransaction(async (client) => {
      await client.query("DELETE FROM deletion_receipts WHERE scope IN ('workspace', 'account')");
      await client.query("DELETE FROM workspace_deletion_jobs");
    });
  });

  it("exports workspace data without credential material and gates non-admins", async () => {
    await resetFakes();
    const owner = await seedUser();
    const workspace = await seedWorkspace(owner, { personal: true, withContent: true });
    currentActor = actorFor(owner, workspace);

    const exported = await api(`/api/v1/workspaces/${workspace.id}/export`, cloudEnv);
    expect(exported.status).toBe(200);
    const text = JSON.stringify(exported.body);
    expect(text).not.toContain("threads-access-token-plain");
    expect(text).not.toContain("access_token");
    expect(text).not.toContain("refresh_token");
    expect(workspaceExportBodySchema.parse(exported.body).workspace.slug).toBe(workspace.slug);
    expect(workspaceExportBodySchema.parse(exported.body).members).toHaveLength(1);
    expect(workspaceExportBodySchema.parse(exported.body).platform_accounts).toHaveLength(1);
    expect(workspaceExportBodySchema.parse(exported.body).platform_accounts[0]).not.toHaveProperty("access_token");
    expect(workspaceExportBodySchema.parse(exported.body).posts).toHaveLength(1);
    expect(workspaceExportBodySchema.parse(exported.body).distributions).toHaveLength(1);
    expect(workspaceExportBodySchema.parse(exported.body).assets).toHaveLength(1);
    expect(workspaceExportBodySchema.parse(exported.body).entitlements.limits.connected_accounts).toBe(2);

    const viewer = await seedUser();
    await systemTransaction(async (client) => {
      await client.query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'viewer')", [
        workspace.id,
        viewer.id,
      ]);
    });
    currentActor = actorFor(viewer, workspace, { role: "viewer" });
    const forbidden = await api(`/api/v1/workspaces/${workspace.id}/export`, cloudEnv);
    expect(forbidden.status).toBe(403);
  });

  it("deletes a personal workspace end to end and keeps the user when other memberships remain", async () => {
    await resetFakes();
    const owner = await seedUser();
    const workspace = await seedWorkspace(owner, { personal: true, withContent: true });
    const other = await seedWorkspace(owner, {});
    currentActor = actorFor(owner, workspace);

    const wrong = await api(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv, {
      body: { confirmation: "nope" },
      method: "POST",
    });
    expect(wrong.status).toBe(400);

    const started = await api(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv, {
      body: { confirmation: workspace.slug },
      method: "POST",
    });
    expect(started.status).toBe(202);
    expect(deletionJobBodySchema.parse(started.body).scope).toBe("workspace");

    const finished = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");
    expect(deletionJobBodySchema.parse(finished.body).steps).toEqual({
      database_deleted: true,
      media_purged: true,
      oauth_revoked: true,
      polar_revoked: true,
    });

    expect(polarCalls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(revokedTokens).toContain("threads-access-token-plain");
    expect(deletedKeys).toContain(workspace.objectKey);
    expect(deletedKeys).toContain(workspace.thumbKey);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [workspace.id])).toBe(0);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM posts WHERE org_id = $1", [workspace.id])).toBe(0);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM distributions WHERE org_id = $1", [workspace.id])).toBe(0);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM users WHERE id = $1", [owner.id])).toBe(1);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [other.id])).toBe(1);
    expect(
      await rowCount(
        "SELECT COUNT(*)::int AS count FROM deletion_receipts WHERE scope = 'workspace' AND org_id = $1",
        [workspace.id],
      ),
    ).toBe(1);
  });

  it("resumes after a media purge failure without revoking Polar twice", async () => {
    await resetFakes();
    const owner = await seedUser();
    const workspace = await seedWorkspace(owner, { withContent: true });
    currentActor = actorFor(owner, workspace);
    storageShouldFail = true;

    const started = await api(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv, {
      body: { confirmation: workspace.slug },
      method: "POST",
    });
    expect(started.status).toBe(202);
    const failed = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(failed.body).status).toBe("failed");
    expect(deletionJobBodySchema.parse(failed.body).last_error_code).toBe("media_purge_failed");
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [workspace.id])).toBe(1);
    expect(polarCalls.filter((call) => call.method === "DELETE")).toHaveLength(1);

    storageShouldFail = false;
    const retried = await api(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv, {
      body: { confirmation: workspace.slug },
      method: "POST",
    });
    expect(retried.status).toBe(202);
    const finished = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(finished.body).status, JSON.stringify(deletionJobBodySchema.parse(finished.body))).toBe("completed");
    expect(polarCalls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [workspace.id])).toBe(0);
  });

  it("retries OAuth revocation before deleting rows", async () => {
    await resetFakes();
    const owner = await seedUser();
    const workspace = await seedWorkspace(owner, { withContent: true });
    currentActor = actorFor(owner, workspace);
    revokeShouldFail = true;

    await api(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv, {
      body: { confirmation: workspace.slug },
      method: "POST",
    });
    const failed = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(failed.body).status).toBe("failed");
    expect(deletionJobBodySchema.parse(failed.body).last_error_code).toBe("oauth_revoke_failed");
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [workspace.id])).toBe(1);
    expect(deletedKeys).toHaveLength(0);

    revokeShouldFail = false;
    await api(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv, {
      body: { confirmation: workspace.slug },
      method: "POST",
    });
    const finished = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");
    expect(revokedTokens).toContain("threads-access-token-plain");
  });

  it("treats an already revoked subscription as cancelled, but not other refusals", async () => {
    await resetFakes();
    const owner = await seedUser();
    const refused = await seedWorkspace(owner, {});
    currentActor = actorFor(owner, refused);
    polarRefusal = "NotPermitted";
    await api(`/api/v1/workspaces/${refused.id}/deletion`, cloudEnv, {
      body: { confirmation: refused.slug },
      method: "POST",
    });
    const failed = await pollJob(`/api/v1/workspaces/${refused.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(failed.body).last_error_code).toBe("polar_revoke_failed");

    polarRefusal = "AlreadyCanceledSubscription";
    await api(`/api/v1/workspaces/${refused.id}/deletion`, cloudEnv, {
      body: { confirmation: refused.slug },
      method: "POST",
    });
    const finished = await pollJob(`/api/v1/workspaces/${refused.id}/deletion`, cloudEnv);
    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");
  });

  it("skips Polar in selfhost mode", async () => {
    await resetFakes();
    const owner = await seedUser();
    const workspace = await seedWorkspace(owner, { withContent: true });
    currentActor = actorFor(owner, workspace);

    const started = await api(`/api/v1/workspaces/${workspace.id}/deletion`, selfhostEnv, {
      body: { confirmation: workspace.slug },
      method: "POST",
    });
    expect(started.status).toBe(202);
    const finished = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, selfhostEnv);
    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");
    expect(polarCalls).toHaveLength(0);
  });

  it("deletes the account, its personal workspace, and sessions while shared workspaces survive", async () => {
    await resetFakes();
    const owner = await seedUser();
    const otherMember = await seedUser();
    const personal = await seedWorkspace(owner, { personal: true, withContent: true });
    const shared = await seedWorkspace(otherMember, {});
    await systemTransaction(async (client) => {
      await client.query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'editor')", [
        shared.id,
        owner.id,
      ]);
    });
    currentActor = actorFor(owner, personal);

    const started = await api("/api/v1/users/me/deletion", cloudEnv, {
      body: { confirmation: "DELETE" },
      method: "POST",
    });
    expect(started.status).toBe(202);
    expect(deletionJobBodySchema.parse(started.body).scope).toBe("account");

    const finished = await pollJob("/api/v1/users/me/deletion", cloudEnv);
    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");

    expect(await rowCount("SELECT COUNT(*)::int AS count FROM users WHERE id = $1", [owner.id])).toBe(0);
    expect(await rowCount('SELECT COUNT(*)::int AS count FROM "user" WHERE id = $1', [owner.authId])).toBe(0);
    expect(await rowCount('SELECT COUNT(*)::int AS count FROM "session" WHERE "userId" = $1', [owner.authId])).toBe(0);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [personal.id])).toBe(0);
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [shared.id])).toBe(1);
    expect(
      await rowCount("SELECT COUNT(*)::int AS count FROM org_members WHERE org_id = $1 AND user_id = $2", [
        shared.id,
        owner.id,
      ]),
    ).toBe(0);
    expect(polarCalls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(deletedKeys).toContain(personal.objectKey);
  });

  it("removes a workspace provisioned while the account was being deleted", async () => {
    await resetFakes();
    const owner = await seedUser();
    const personal = await seedWorkspace(owner, { personal: true, withContent: true });
    currentActor = actorFor(owner, personal);
    let provisioned: SeededWorkspace | undefined;
    duringRevoke = async () => {
      provisioned = await seedWorkspace(owner, {});
    };

    await api("/api/v1/users/me/deletion", cloudEnv, {
      body: { confirmation: "DELETE" },
      method: "POST",
    });
    const finished = await pollJob("/api/v1/users/me/deletion", cloudEnv);
    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");

    expect(
      await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [
        provisioned?.id,
      ]),
    ).toBe(0);
  });

  it("refuses account deletion while it would leave other members without an admin", async () => {
    await resetFakes();
    const owner = await seedUser();
    const teammate = await seedUser();
    const shared = await seedWorkspace(owner, {});
    await addMember(shared.id, teammate.id, "editor");
    currentActor = actorFor(owner, shared);

    const result = await api("/api/v1/users/me/deletion", cloudEnv, {
      body: { confirmation: "DELETE" },
      method: "POST",
    });

    expect(result.status).toBe(409);
    expect(deletionJobBodySchema.parse(result.body).error?.code).toBe("sole_workspace_admin");
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM org_members WHERE org_id = $1", [shared.id])).toBe(2);
  });

  it("refuses account deletion while other people are in the personal workspace", async () => {
    await resetFakes();
    const owner = await seedUser();
    const teammate = await seedUser();
    const personal = await seedWorkspace(owner, { personal: true, withContent: true });
    await addMember(personal.id, teammate.id, "admin");
    currentActor = actorFor(owner, personal);

    const result = await api("/api/v1/users/me/deletion", cloudEnv, {
      body: { confirmation: "DELETE" },
      method: "POST",
    });

    expect(result.status).toBe(409);
    expect(deletionJobBodySchema.parse(result.body).error?.code).toBe("personal_workspace_shared");
    expect(await rowCount("SELECT COUNT(*)::int AS count FROM organizations WHERE id = $1", [personal.id])).toBe(1);
    expect(deletedKeys).toHaveLength(0);
  });

  it("keeps the installation owner's account when their only workspace is deleted", async () => {
    await resetFakes();
    await withInstallationOwner(async (owner) => {
      const workspace = await seedWorkspace(owner, { personal: true });
      currentActor = actorFor(owner, workspace, { installationOwner: true });

      await api(`/api/v1/workspaces/${workspace.id}/deletion`, selfhostEnv, {
        body: { confirmation: workspace.slug },
        method: "POST",
      });
      const finished = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, selfhostEnv);

      expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");
      expect(await rowCount("SELECT COUNT(*)::int AS count FROM users WHERE id = $1 AND installation_owner", [owner.id])).toBe(1);
    });
  });

  it("resumes an interrupted deletion when its progress is read", async () => {
    await resetFakes();
    const owner = await seedUser();
    const workspace = await seedWorkspace(owner, { withContent: true });
    currentActor = actorFor(owner, workspace);
    await systemTransaction(async (client) => {
      await client.query(
        `INSERT INTO workspace_deletion_jobs (scope, org_id, requested_by_user_id, status, attempt_count, lease_expires_at)
         VALUES ('workspace', $1, $2, 'running', 1, now() - interval '1 minute')`,
        [workspace.id, owner.id],
      );
    });

    const finished = await pollJob(`/api/v1/workspaces/${workspace.id}/deletion`, cloudEnv);

    expect(deletionJobBodySchema.parse(finished.body).status).toBe("completed");
    expect(deletedKeys).toContain(workspace.objectKey);
  });

  it("blocks installation owners from account deletion", async () => {
    await resetFakes();
    await withInstallationOwner(async (owner) => {
      const workspace = await seedWorkspace(owner, { personal: true });
      currentActor = actorFor(owner, workspace, { installationOwner: true });

      const result = await api("/api/v1/users/me/deletion", cloudEnv, {
        body: { confirmation: "DELETE" },
        method: "POST",
      });
      expect(result.status).toBe(409);
      expect(deletionJobBodySchema.parse(result.body).error?.code).toBe("installation_owner_account");
    });
  });
});
