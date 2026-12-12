import { databaseOf, runnerFor } from "../test-support/bindings";
import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import type { JwtIdentity } from "@meltiply/auth";
import type { Queryable } from "@meltiply/database";
import { ProviderRegistry } from "@meltiply/providers";
import type { OAuthConnection } from "@meltiply/providers";
import { createStorageServiceTest } from "@meltiply/storage";
import { Effect } from "effect";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { withSystemTransactionEffect as automationTransaction } from "../../automation/src/database";
import { processDistributionMessage } from "../../automation/src/distribution";
import type { AutomationEnv } from "../../automation/src/env";
import type { OutboxMessage } from "../../automation/src/messages";
import { integrationJobLayer } from "../../automation/test/integration-doubles";
import {
  fakePlatformCapability,
  fakeProviderAdapter,
  fakeProviderRegistry,
} from "../../automation/test/test-doubles";
import { createApiApp } from "../src/app";
import { createBoundAssetApiService } from "../test-support/asset-service";
import { CoreApiError } from "../src/api-errors";
import type { ApiRuntimeEnv, ApiWorkerEnvironment } from "../src/bindings";
import { createCoreApiService } from "../src/core-service";
import { authenticatedPoolFor, systemPoolFor, withSystemTransactionEffect } from "../src/database";
import { storageShapeFromLayer } from "../test-support/fakes";
import { saveOAuthConnectionEffect } from "../src/oauth-connection";
import { createPostApiService } from "../src/post-service";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) {
  throw new Error("MELTIPLY_DATABASE_TEST_URL is required for PostgreSQL integration suites");
}
const describeIntegration = describe;

const seededUserId = "10000000-0000-4000-8000-000000000001";
const organizationId = "f8000000-0000-4000-8000-000000000001";
const profileId = "f9000000-0000-4000-8000-000000000001";
const secondProfileId = "f9000000-0000-4000-8000-000000000002";
const accountId = "fa000000-0000-4000-8000-000000000001";

const baseEnv = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  DB_AUTHENTICATED: { connectionString } as Hyperdrive,
  DB_SYSTEM: {
    connectionString: integrationDatabaseUrl(process.env.MELTIPLY_DATABASE_TEST_URL, "system"),
  } as Hyperdrive,
  ENVIRONMENT: "test",
  TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  VERSION: "entitlements-test",
} satisfies ApiRuntimeEnv;
const cloudEnv = { ...baseEnv, DEPLOYMENT_MODE: "cloud" } satisfies ApiRuntimeEnv;
const selfhostEnv = { ...baseEnv, DEPLOYMENT_MODE: "selfhost" } satisfies ApiRuntimeEnv;

const runBound = runnerFor(baseEnv);

const capabilities = new ProviderRegistry()
  .capabilities()
  .map((capability) =>
    capability.platform === "threads" ? { ...capability, publish: true } : capability,
  );
const assetService = createBoundAssetApiService({
  storageService: storageShapeFromLayer(createStorageServiceTest()),
});
const coreService = createCoreApiService(capabilities);
const postService = createPostApiService(capabilities);

const identity: JwtIdentity = {
  email: "alpha@meltiply.local",
  emailVerified: true,
  name: "Alpha Creator",
  subject: "auth_user_local_alpha",
};

const app: Hono<ApiWorkerEnvironment> = createApiApp({
  assetService,
  coreService,
  postService,
  resolveActor: async () => ({
    authUserId: "auth_user_local_alpha",
    claims: {
      organizationId,
      organizationRole: "admin",
      subject: "auth_user_local_alpha",
      userId: seededUserId,
    },
    displayName: "Alpha Creator",
    email: "alpha@meltiply.local",
    isInstallationOwner: false,
    role: "admin",
    userId: seededUserId,
    workspace: { id: organizationId, name: "Entitlements Studio", slug: "entitlements-studio" },
  }),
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

async function provisionStudio(): Promise<void> {
  await systemTransaction(async (client) => {
    await client.query("DELETE FROM organizations WHERE id = $1", [organizationId]);
    await client.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      organizationId,
      "Entitlements Studio",
      "entitlements-studio",
    ]);
    await client.query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')", [
      organizationId,
      seededUserId,
    ]);
    await client.query(
      `INSERT INTO brand_profiles (id, org_id, name, color) VALUES ($1, $2, 'Entitlements Brand', '#1d4ed8')`,
      [profileId, organizationId],
    );
    await client.query(
      `INSERT INTO brand_profiles (id, org_id, name, color) VALUES ($1, $2, 'Second Brand', '#b91c1c')`,
      [secondProfileId, organizationId],
    );
    await client.query(
      `INSERT INTO usage_reconciliation_state (org_id, next_reconciliation_at)
       VALUES ($1, now() - INTERVAL '1 minute')`,
      [organizationId],
    );
  });
  await setEntitlements();
}

async function setEntitlements(
  overrides: {
    max_connected_accounts?: number;
    max_daily_publishes?: number;
    max_storage_bytes?: number;
    override_daily_publishes?: number | null;
    publishing_frozen?: boolean;
    status?: "active" | "suspended";
  } = {},
): Promise<void> {
  await systemTransaction(async (client) => {
    await client.query(
      `INSERT INTO workspace_entitlements (
         org_id, max_connected_accounts, max_daily_publishes, max_storage_bytes,
         override_daily_publishes, publishing_frozen, status, suspended_at, suspension_reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7,
         CASE WHEN $7 = 'suspended' THEN now() ELSE NULL END,
         CASE WHEN $7 = 'suspended' THEN 'Abuse review' ELSE NULL END)
       ON CONFLICT (org_id) DO UPDATE SET
         max_connected_accounts = EXCLUDED.max_connected_accounts,
         max_daily_publishes = EXCLUDED.max_daily_publishes,
         max_storage_bytes = EXCLUDED.max_storage_bytes,
         override_daily_publishes = EXCLUDED.override_daily_publishes,
         publishing_frozen = EXCLUDED.publishing_frozen,
         status = EXCLUDED.status,
         suspended_at = EXCLUDED.suspended_at,
         suspension_reason = EXCLUDED.suspension_reason,
         updated_at = now()`,
      [
        organizationId,
        overrides.max_connected_accounts ?? 2,
        overrides.max_daily_publishes ?? 10,
        overrides.max_storage_bytes ?? 268435456,
        overrides.override_daily_publishes ?? null,
        overrides.publishing_frozen ?? false,
        overrides.status ?? "active",
      ],
    );
  });
}

async function seedAccount(): Promise<void> {
  await systemTransaction(async (client) => {
    await client.query(
      `INSERT INTO platform_accounts
         (id, org_id, brand_profile_id, platform, platform_user_id, access_token)
       VALUES ($1, $2, $3, 'threads', 'entitlements-seeded-user', 'seeded-token')`,
      [accountId, organizationId, profileId],
    );
  });
}

async function resetStudio(): Promise<void> {
  await systemTransaction(async (client) => {
    await client.query(`DELETE FROM provider_operation_media WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM provider_operations WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM distributions WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM outbox_events WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM posts WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM asset_upload_sessions WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM assets WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM platform_accounts WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM usage_records WHERE org_id = $1`, [organizationId]);
    await client.query(`DELETE FROM async_job_events WHERE org_id = $1`, [organizationId]);
  });
  await setEntitlements();
}

let keyCounter = 0;
function nextKey(prefix: string): string {
  keyCounter += 1;
  return `entitlements-${prefix}-${keyCounter}`;
}

async function api(
  path: string,
  env: ApiRuntimeEnv,
  init: { body?: unknown; idempotencyKey?: string; method?: string } = {},
) {
  const response = await app.request(
    path,
    {
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      headers: {
        Authorization: "Bearer entitlements.jwt",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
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

const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    details: z.array(z.object({ limit: z.number().optional() }).loose()).optional(),
  }),
});

function errorCodeOf(envelope: z.infer<typeof errorEnvelopeSchema>): string {
  return envelope.error.code;
}

const createdPostSchema = z.object({ id: z.string() });

async function createPost(env: ApiRuntimeEnv): Promise<string> {
  const created = await api("/api/v1/posts", env, {
    body: {
      brand_profile_id: profileId,
      default_text: "Entitlement probe",
      title: "Probe",
    },
    idempotencyKey: nextKey("post"),
    method: "POST",
  });
  expect(created.status).toBe(201);
  return createdPostSchema.parse(created.body).id;
}

function schedulePost(postId: string, env: ApiRuntimeEnv) {
  return api(`/api/v1/posts/${postId}/schedule`, env, {
    body: {
      brand_profile_id: profileId,
      scheduled_at: null,
      targets: [{ platform_account_id: accountId }],
    },
    idempotencyKey: nextKey("schedule"),
    method: "POST",
  });
}

function uploadSession(env: ApiRuntimeEnv, fileSize: number) {
  return api("/api/v1/asset-upload-sessions", env, {
    body: {
      asset_type: "image",
      brand_profile_id: profileId,
      content_type: "image/png",
      file_size: fileSize,
      filename: "probe.png",
      title: "Probe upload",
    },
    idempotencyKey: nextKey("upload"),
    method: "POST",
  });
}

describeIntegration("workspace entitlements with PostgreSQL", () => {
  beforeAll(async () => {
    await provisionStudio();
  });

  afterAll(async () => {
    await systemTransaction(async (client) => {
      await client.query("DELETE FROM organizations WHERE id = $1", [organizationId]);
    });
    await authenticatedPoolFor(databaseOf(baseEnv)).end();
    await systemPoolFor(databaseOf(baseEnv)).end();
  });

  it("reads effective limits, overrides, and live usage for members only", async () => {
    await resetStudio();
    await seedAccount();
    await setEntitlements({
      max_connected_accounts: 3,
      max_daily_publishes: 4,
      max_storage_bytes: 100000,
      override_daily_publishes: 2,
    });

    const read = await api(`/api/v1/workspaces/${organizationId}/entitlements`, cloudEnv);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      deployment_mode: "cloud",
      limits: { connected_accounts: 3, daily_publishes: 2, storage_bytes: 100000 },
      overrides: { connected_accounts: null, daily_publishes: 2, storage_bytes: null },
      plan_tier: "free",
      status: "active",
      subscription_status: "none",
      usage: { connected_accounts: 1, daily_publishes_today: 0, storage_bytes: 0 },
      workspace_id: organizationId,
    });

    const foreign = await api(
      "/api/v1/workspaces/00000000-0000-4000-8000-000000000099/entitlements",
      cloudEnv,
    );
    expect(foreign.status).toBe(404);
  });

  it("blocks connecting beyond the connected-account limit in cloud, and never in selfhost", async () => {
    await resetStudio();
    await setEntitlements({ max_connected_accounts: 1 });
    const connect = (env: ApiRuntimeEnv, brandProfileId: string, platformUserId: string) => {
      const connection: OAuthConnection = {
        accessToken: "provider-token",
        account: { displayName: "Creator", id: platformUserId },
        scopes: [],
      };
      return runnerFor(env)(
        saveOAuthConnectionEffect(
          env,
          "threads",
          { brandProfileId, organizationId, userId: seededUserId },
          connection,
        ),
      );
    };

    await connect(cloudEnv, profileId, "ent-first");
    const refused = await connect(cloudEnv, secondProfileId, "ent-second").catch(
      (cause: unknown) => cause,
    );
    expect(refused).toBeInstanceOf(CoreApiError);
    expect(refused).toMatchObject({ code: "connected_account_limit_reached", status: 403 });

    await connect(selfhostEnv, secondProfileId, "ent-third");
  });

  it("blocks uploads beyond the storage limit in cloud, and never in selfhost", async () => {
    await resetStudio();
    await seedAccount();
    await setEntitlements({ max_storage_bytes: 1024 });

    const refused = await uploadSession(cloudEnv, 2048);
    expect(refused.status).toBe(403);
    const refusedError = errorEnvelopeSchema.parse(refused.body);
    expect(errorCodeOf(refusedError)).toBe("storage_limit_reached");
    expect(refusedError.error.details?.[0]?.limit).toBe(1024);

    expect((await uploadSession(cloudEnv, 512)).status).toBe(201);
    expect((await uploadSession(selfhostEnv, 2048)).status).toBe(201);
  });

  it("enforces daily publishes, publishing freeze, and suspension at scheduling", async () => {
    await resetStudio();
    await seedAccount();
    await setEntitlements({ max_daily_publishes: 1 });

    const first = await createPost(cloudEnv);
    expect((await schedulePost(first, cloudEnv)).status).toBe(200);

    const secondPost = await createPost(cloudEnv);
    const limited = await schedulePost(secondPost, cloudEnv);
    expect(limited.status).toBe(429);
    expect(errorCodeOf(errorEnvelopeSchema.parse(limited.body))).toBe(
      "daily_publish_limit_reached",
    );
    expect(limited.headers.get("Retry-After")).toBeTruthy();

    await setEntitlements({ max_daily_publishes: 1, publishing_frozen: true });
    const thirdPost = await createPost(cloudEnv);
    const frozen = await schedulePost(thirdPost, cloudEnv);
    expect(frozen.status).toBe(403);
    expect(errorCodeOf(errorEnvelopeSchema.parse(frozen.body))).toBe("publishing_frozen");

    await setEntitlements({ max_daily_publishes: 1, status: "suspended" });
    const fourthPost = await createPost(cloudEnv);
    const suspended = await schedulePost(fourthPost, cloudEnv);
    expect(suspended.status).toBe(403);
    expect(errorCodeOf(errorEnvelopeSchema.parse(suspended.body))).toBe("workspace_suspended");

    const suspendedUpload = await uploadSession(cloudEnv, 512);
    expect(suspendedUpload.status).toBe(403);
    expect(errorCodeOf(errorEnvelopeSchema.parse(suspendedUpload.body))).toBe(
      "workspace_suspended",
    );

    const read = await api(`/api/v1/workspaces/${organizationId}/entitlements`, cloudEnv);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ status: "suspended" });

    expect((await schedulePost(fourthPost, selfhostEnv)).status).toBe(200);
  });

  it("halts queued publishes in the automation consumer while suspended or frozen", async () => {
    await resetStudio();
    await seedAccount();

    let publishCalls = 0;
    const registry = fakeProviderRegistry({
      threads: fakeProviderAdapter("threads", {
        capability: fakePlatformCapability("threads", { publish: true }),
        lookupPublication: async () => ({ state: "not_found" as const }),
        publish: async () => {
          publishCalls += 1;
          return { outcome: "confirmed_success" as const };
        },
        retryPolicy: { baseDelaySeconds: 15, maxAttempts: 5, maxDelaySeconds: 300 },
      }),
    });
    const automationBase = {
      DB_SYSTEM: baseEnv.DB_SYSTEM,
      ENVIRONMENT: "test",
      TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
      VERSION: "entitlements-test",
    } satisfies AutomationEnv;
    const cloudAutomationEnv = {
      ...automationBase,
      DEPLOYMENT_MODE: "cloud",
    } satisfies AutomationEnv;
    const selfhostAutomationEnv = {
      ...automationBase,
      DEPLOYMENT_MODE: "selfhost",
    } satisfies AutomationEnv;

    let sequence = 0;
    async function seedQueuedDistribution(): Promise<string> {
      sequence += 1;
      const suffix = String(sequence).padStart(12, "0");
      const postId = `fb000000-0000-4000-8000-${suffix}`;
      const distributionId = `fc000000-0000-4000-8000-${suffix}`;
      await systemTransaction(async (client) => {
        await client.query(
          `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
           VALUES ($1, $2, $3, 'Queued probe', 'Queued text', 'active')`,
          [postId, organizationId, profileId],
        );
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id, platform, status, attachment_ids)
           VALUES ($1, $2, $3, $4, $5, 'threads', 'queued', NULL)`,
          [distributionId, organizationId, profileId, postId, accountId],
        );
      });
      return distributionId;
    }

    async function process(env: AutomationEnv, distributionId: string) {
      const message: OutboxMessage = {
        aggregate_id: distributionId,
        event_id: `entitlements-consumer-${distributionId}`,
        organization_id: organizationId,
        payload: { distribution_id: distributionId, version: 1 },
        topic: "distribution.publish.requested",
        type: "outbox.event",
        version: 1,
      };
      return Effect.runPromise(
        processDistributionMessage(env, message, {
          decryptToken: async (stored) => stored,
          providerRegistry: registry,
        }).pipe(Effect.provide(integrationJobLayer(env, registry))),
      );
    }

    async function distributionState(distributionId: string) {
      return systemTransaction(async (client) => {
        const result = await client.query<{
          failure_code: string | null;
          failure_retryable: boolean | null;
          status: string;
        }>("SELECT status, failure_code, failure_retryable FROM distributions WHERE id = $1", [
          distributionId,
        ]);
        const operations = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM provider_operations WHERE distribution_id = $1",
          [distributionId],
        );
        return { operations: operations.rows[0]?.count, row: result.rows[0] };
      });
    }

    await setEntitlements({ status: "suspended" });
    const suspendedDistribution = await seedQueuedDistribution();
    expect(await process(cloudAutomationEnv, suspendedDistribution)).toBe("skipped");
    expect(publishCalls).toBe(0);
    const suspendedState = await distributionState(suspendedDistribution);
    expect(suspendedState.row).toMatchObject({
      failure_code: "workspace_suspended",
      failure_retryable: true,
      status: "failed",
    });
    expect(suspendedState.operations).toBe("0");

    await setEntitlements({ publishing_frozen: true });
    const frozenDistribution = await seedQueuedDistribution();
    expect(await process(cloudAutomationEnv, frozenDistribution)).toBe("skipped");
    expect(publishCalls).toBe(0);
    expect((await distributionState(frozenDistribution)).row).toMatchObject({
      failure_code: "publishing_frozen",
      failure_retryable: true,
      status: "failed",
    });

    await setEntitlements({ status: "suspended" });
    const selfhostDistribution = await seedQueuedDistribution();
    expect(await process(selfhostAutomationEnv, selfhostDistribution)).toBe("processed");
    expect(publishCalls).toBe(1);
    expect((await distributionState(selfhostDistribution)).row?.status).not.toBe("failed");
  });

  it("bounds cross-day retries by today's daily publish cap without double-counting same-day retries", async () => {
    await resetStudio();
    await seedAccount();

    let sequence = 100;
    async function seedFailedDistribution(createdDaysAgo: number): Promise<string> {
      sequence += 1;
      const suffix = String(sequence).padStart(12, "0");
      const postId = `fb000000-0000-4000-8000-${suffix}`;
      const distributionId = `fc000000-0000-4000-8000-${suffix}`;
      await systemTransaction(async (client) => {
        await client.query(
          `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
           VALUES ($1, $2, $3, 'Retry probe', 'Retry text', 'active')`,
          [postId, organizationId, profileId],
        );
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform_account_id, platform, status,
              attachment_ids, failure_code, failure_retryable, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 'threads', 'failed', NULL, 'provider_error', TRUE,
              now() - make_interval(days => $6), now() - make_interval(days => $6))`,
          [distributionId, organizationId, profileId, postId, accountId, createdDaysAgo],
        );
      });
      return distributionId;
    }

    function retry(distributionId: string) {
      return api(`/api/v1/distributions/${distributionId}/retry`, cloudEnv, {
        idempotencyKey: nextKey("retry"),
        method: "POST",
      });
    }

    await setEntitlements({ max_daily_publishes: 2 });
    const yesterdayA = await seedFailedDistribution(1);
    const yesterdayB = await seedFailedDistribution(1);
    const yesterdayC = await seedFailedDistribution(1);

    expect((await retry(yesterdayA)).status).toBe(202);
    expect((await retry(yesterdayB)).status).toBe(202);
    const limited = await retry(yesterdayC);
    expect(limited.status).toBe(429);
    expect(errorCodeOf(errorEnvelopeSchema.parse(limited.body))).toBe(
      "daily_publish_limit_reached",
    );
    const stillFailed = await systemTransaction(async (client) => {
      const result = await client.query<{ status: string }>(
        "SELECT status FROM distributions WHERE id = $1",
        [yesterdayC],
      );
      return result.rows[0]?.status;
    });
    expect(stillFailed).toBe("failed");

    // A same-day failure retries within a cap of 1: creation already counted
    // it today, so the retry must not double-count its own row.
    await resetStudio();
    await seedAccount();
    await setEntitlements({ max_daily_publishes: 1 });
    const today = await seedFailedDistribution(0);
    expect((await retry(today)).status).toBe(202);
  });

  it("rechecks suspension after prepare so a mid-flight suspend still stops the publish", async () => {
    await resetStudio();
    await seedAccount();
    await setEntitlements({ status: "active" });

    let publishCalls = 0;
    const registry = fakeProviderRegistry({
      threads: fakeProviderAdapter("threads", {
        capability: fakePlatformCapability("threads", { publish: true }),
        lookupPublication: async () => ({ state: "not_found" as const }),
        publish: async () => {
          publishCalls += 1;
          return { outcome: "confirmed_success" as const };
        },
        retryPolicy: { baseDelaySeconds: 15, maxAttempts: 5, maxDelaySeconds: 300 },
      }),
    });
    const cloudAutomationEnv = {
      DB_SYSTEM: baseEnv.DB_SYSTEM,
      DEPLOYMENT_MODE: "cloud",
      ENVIRONMENT: "test",
      TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
      VERSION: "entitlements-test",
    } satisfies AutomationEnv;

    const postId = "fb000000-0000-4000-8000-000000000901";
    const distributionId = "fc000000-0000-4000-8000-000000000901";
    await systemTransaction(async (client) => {
      await client.query(
        `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
         VALUES ($1, $2, $3, 'Mid-flight probe', 'Mid-flight text', 'active')`,
        [postId, organizationId, profileId],
      );
      await client.query(
        `INSERT INTO distributions
           (id, org_id, brand_profile_id, post_id, platform_account_id, platform, status, attachment_ids)
         VALUES ($1, $2, $3, $4, $5, 'threads', 'queued', NULL)`,
        [distributionId, organizationId, profileId, postId, accountId],
      );
    });

    // Commit the suspension exactly between prepare() and the provider call:
    // the wrapping transaction lets the first (prepare) transaction through,
    // then suspends before the recheck transaction reads entitlements.
    let transactionCalls = 0;
    const suspendingTransaction: typeof automationTransaction = (envArg, operation) =>
      Effect.promise(async () => {
        transactionCalls += 1;
        if (transactionCalls === 2) {
          await setEntitlements({ status: "suspended" });
        }
      }).pipe(Effect.flatMap(() => automationTransaction(envArg, operation)));

    const message: OutboxMessage = {
      aggregate_id: distributionId,
      event_id: `entitlements-midflight-${distributionId}`,
      organization_id: organizationId,
      payload: { distribution_id: distributionId, version: 1 },
      topic: "distribution.publish.requested",
      type: "outbox.event",
      version: 1,
    };
    const outcome = await Effect.runPromise(
      processDistributionMessage(cloudAutomationEnv, message, {
        decryptToken: async (stored) => stored,
        providerRegistry: registry,
        transaction: suspendingTransaction,
      }).pipe(Effect.provide(integrationJobLayer(cloudAutomationEnv, registry))),
    );
    expect(outcome).toBe("skipped");
    expect(transactionCalls).toBeGreaterThanOrEqual(3);
    expect(publishCalls).toBe(0);

    const state = await systemTransaction(async (client) => {
      const result = await client.query<{ failure_code: string | null; status: string }>(
        "SELECT status, failure_code FROM distributions WHERE id = $1",
        [distributionId],
      );
      return result.rows[0];
    });
    expect(state).toMatchObject({ failure_code: "workspace_suspended", status: "failed" });
  });
});
