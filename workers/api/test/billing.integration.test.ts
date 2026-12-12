import { createHmac } from "node:crypto";

import { databaseOf, runnerFor } from "../test-support/bindings";
import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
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
import type { ApiRuntimeEnv, ApiWorkerEnvironment } from "../src/bindings";
import { createCoreApiService } from "../src/core-service";
import { authenticatedPoolFor, systemPoolFor, withSystemTransactionEffect } from "../src/database";
import { createPostApiService } from "../src/post-service";
import { storageShapeFromLayer } from "../test-support/fakes";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) {
  throw new Error("MELTIPLY_DATABASE_TEST_URL is required for PostgreSQL integration suites");
}
const describeIntegration = describe;

const seededUserId = "10000000-0000-4000-8000-000000000001";
const organizationId = "f8000000-0000-4000-8000-000000000002";
const profileId = "f9000000-0000-4000-8000-000000000002";
const polarWebhookSecret = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
const runPrefix = `billing-test-${Date.now()}`;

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
  POLAR_WEBHOOK_SECRET: polarWebhookSecret,
  TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  VERSION: "billing-test",
} satisfies ApiRuntimeEnv;
const cloudEnv = { ...baseEnv, DEPLOYMENT_MODE: "cloud" } satisfies ApiRuntimeEnv;
const selfhostEnv = { ...baseEnv, DEPLOYMENT_MODE: "selfhost" } satisfies ApiRuntimeEnv;
const unconfiguredCloudEnv = {
  ...baseEnv,
  DEPLOYMENT_MODE: "cloud",
  POLAR_ACCESS_TOKEN: undefined,
  POLAR_PRODUCT_PRO_ID: undefined,
  POLAR_PRODUCT_TEAM_ID: undefined,
  POLAR_WEBHOOK_SECRET: undefined,
} satisfies ApiRuntimeEnv;

const runBound = runnerFor(baseEnv);

const capabilities = new ProviderRegistry().capabilities();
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

let viewerMode = false;
const app: Hono<ApiWorkerEnvironment> = createApiApp({
  assetService,
  coreService,
  polarFetch: fakePolarFetch,
  postService,
  resolveActor: async () => ({
    authUserId: "auth_user_local_alpha",
    claims: {
      organizationId,
      organizationRole: viewerMode ? "viewer" : "admin",
      subject: "auth_user_local_alpha",
      userId: seededUserId,
    },
    displayName: "Alpha Creator",
    email: "alpha@meltiply.local",
    isInstallationOwner: false,
    role: viewerMode ? "viewer" : "admin",
    userId: seededUserId,
    workspace: { id: organizationId, name: "Billing Studio", slug: "billing-studio" },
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
    await client.query("DELETE FROM webhook_events WHERE provider = 'polar'");
    await client.query("DELETE FROM organizations WHERE id = $1", [organizationId]);
    await client.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      organizationId,
      "Billing Studio",
      "billing-studio",
    ]);
    await client.query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')", [
      organizationId,
      seededUserId,
    ]);
    await client.query(
      `INSERT INTO brand_profiles (id, org_id, name, color) VALUES ($1, $2, 'Billing Brand', '#1d4ed8')`,
      [profileId, organizationId],
    );
    await client.query(
      `INSERT INTO workspace_entitlements (org_id, override_daily_publishes) VALUES ($1, 7)
       ON CONFLICT (org_id) DO NOTHING`,
      [organizationId],
    );
  });
}

async function resetStudio(): Promise<void> {
  await systemTransaction(async (client) => {
    await client.query("DELETE FROM distributions WHERE org_id = $1", [organizationId]);
    await client.query("DELETE FROM posts WHERE org_id = $1", [organizationId]);
    await client.query(
      `UPDATE workspace_entitlements
       SET plan_tier = 'free', subscription_status = 'none',
           max_connected_accounts = 2, max_daily_publishes = 10, max_storage_bytes = 268435456,
           override_daily_publishes = 7,
           polar_customer_id = NULL, polar_subscription_id = NULL,
           polar_current_period_start = NULL, polar_current_period_end = NULL,
           polar_cancel_at_period_end = FALSE, polar_last_event_at = NULL,
           updated_at = now()
       WHERE org_id = $1`,
      [organizationId],
    );
  });
}

let webhookCounter = 0;
function nextWebhookId(): string {
  webhookCounter += 1;
  return `${runPrefix}-evt-${webhookCounter}`;
}

let keyCounter = 0;
function nextKey(prefix: string): string {
  keyCounter += 1;
  return `billing-${prefix}-${keyCounter}`;
}

interface PolarCall {
  readonly body: unknown;
  readonly url: string;
}

const polarCalls: PolarCall[] = [];
let polarCustomerSessionStatus = 201;

async function fakePolarFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  const url = String(input);
  polarCalls.push({
    body: init?.body === undefined ? null : JSON.parse(String(init.body)),
    url,
  });
  if (url.endsWith("/v1/checkouts/")) {
    return new Response(
      JSON.stringify({
        expires_at: "2026-01-02T00:00:00Z",
        url: "https://checkout.polar.sh/checkout_test_1",
      }),
      { headers: { "Content-Type": "application/json" }, status: 201 },
    );
  }
  if (url.endsWith("/v1/customer-sessions/")) {
    return new Response(
      JSON.stringify({
        customer_portal_url: "https://polar.sh/portal/session_test_1",
        expires_at: "2026-01-01T01:00:00Z",
      }),
      { headers: { "Content-Type": "application/json" }, status: polarCustomerSessionStatus },
    );
  }
  return new Response("unexpected url", { status: 500 });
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
        Authorization: "Bearer billing.jwt",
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
  error: z.object({ code: z.string() }),
});

function signPolar(body: string, webhookId: string, timestampSeconds: number): string {
  const key = Buffer.from(polarWebhookSecret.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key)
    .update(`${webhookId}.${timestampSeconds}.${body}`)
    .digest("base64");
  return `v1,${signature}`;
}

async function sendPolarWebhook(
  body: string,
  env: ApiRuntimeEnv = cloudEnv,
  options: { signature?: string; webhookId?: string } = {},
) {
  const webhookId = options.webhookId ?? nextWebhookId();
  const timestampSeconds = Math.floor(Date.now() / 1000);
  const response = await app.request(
    "/api/v1/webhooks/polar",
    {
      body,
      headers: {
        "Content-Type": "application/json",
        "webhook-id": webhookId,
        "webhook-signature": options.signature ?? signPolar(body, webhookId, timestampSeconds),
        "webhook-timestamp": String(timestampSeconds),
      },
      method: "POST",
    },
    env,
  );
  return { response, status: response.status, webhookId };
}

function subscriptionEvent(
  overrides: {
    cancel_at_period_end?: boolean;
    modified_at?: string;
    product_id?: string;
    status?: string;
    type?: string;
  } = {},
) {
  return {
    api_version: "2026-10",
    data: {
      cancel_at_period_end: overrides.cancel_at_period_end ?? false,
      created_at: "2026-01-01T00:00:00Z",
      current_period_end: "2026-02-01T00:00:00Z",
      current_period_start: "2026-01-01T00:00:00Z",
      customer: { external_id: organizationId, id: "cus_test_1" },
      customer_id: "cus_test_1",
      id: "sub_test_1",
      metadata: { meltiply_plan_tier: "pro", workspace_id: organizationId },
      modified_at: overrides.modified_at ?? "2026-01-10T00:00:00Z",
      product: { id: overrides.product_id ?? "prod_pro_1", metadata: {} },
      product_id: overrides.product_id ?? "prod_pro_1",
      status: overrides.status ?? "active",
    },
    timestamp: overrides.modified_at ?? "2026-01-10T00:00:00Z",
    type: overrides.type ?? "subscription.active",
  };
}

async function entitlementRow() {
  return systemTransaction(async (client) => {
    const result = await client.query<{
      max_daily_publishes: number;
      plan_tier: string;
      polar_cancel_at_period_end: boolean;
      polar_customer_id: string | null;
      polar_last_event_at: Date | string | null;
      subscription_status: string;
    }>(
      `SELECT plan_tier, subscription_status, max_daily_publishes,
              polar_customer_id, polar_cancel_at_period_end, polar_last_event_at
       FROM workspace_entitlements WHERE org_id = $1`,
      [organizationId],
    );
    return result.rows[0];
  });
}

async function webhookOutcome(webhookId: string): Promise<string | undefined> {
  return systemTransaction(async (client) => {
    const result = await client.query<{ outcome: string }>(
      "SELECT outcome FROM webhook_events WHERE provider = 'polar' AND event_id = $1",
      [webhookId],
    );
    return result.rows[0]?.outcome;
  });
}

describeIntegration("Polar billing with PostgreSQL", () => {
  beforeAll(async () => {
    await provisionStudio();
  });

  afterAll(async () => {
    await systemTransaction(async (client) => {
      await client.query("DELETE FROM webhook_events WHERE provider = 'polar'");
      await client.query("DELETE FROM organizations WHERE id = $1", [organizationId]);
    });
    await authenticatedPoolFor(databaseOf(baseEnv)).end();
    await systemPoolFor(databaseOf(baseEnv)).end();
  });

  it("applies a signed subscription webhook and preserves manual overrides", async () => {
    await resetStudio();

    const sent = await sendPolarWebhook(JSON.stringify(subscriptionEvent()));
    expect(sent.status).toBe(202);
    expect(await webhookOutcome(sent.webhookId)).toBe("processed");

    const row = await entitlementRow();
    expect(row).toMatchObject({
      max_daily_publishes: 100,
      plan_tier: "pro",
      polar_cancel_at_period_end: false,
      polar_customer_id: "cus_test_1",
      subscription_status: "active",
    });

    const read = await api(`/api/v1/workspaces/${organizationId}/entitlements`, cloudEnv);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      billing: {
        configured: true,
        polar_customer_id: "cus_test_1",
        polar_subscription_id: "sub_test_1",
      },
      limits: { daily_publishes: 7 },
      plan_tier: "pro",
    });

    viewerMode = true;
    try {
      const memberRead = await api(`/api/v1/workspaces/${organizationId}/entitlements`, cloudEnv);
      expect(memberRead.status).toBe(200);
      expect(memberRead.body).toMatchObject({
        billing: { polar_customer_id: null, polar_subscription_id: null },
        plan_tier: "pro",
      });
    } finally {
      viewerMode = false;
    }
  });

  it("replays duplicate deliveries idempotently and rejects bad signatures", async () => {
    await resetStudio();
    const webhookId = nextWebhookId();
    const payload = JSON.stringify(subscriptionEvent());

    expect((await sendPolarWebhook(payload, cloudEnv, { webhookId })).status).toBe(202);
    expect((await sendPolarWebhook(payload, cloudEnv, { webhookId })).status).toBe(202);
    expect(await entitlementRow()).toMatchObject({ plan_tier: "pro" });

    const forged = await sendPolarWebhook(payload, cloudEnv, {
      signature: signPolar(payload, webhookId, Math.floor(Date.now() / 1000) - 10_000),
      webhookId: nextWebhookId(),
    });
    expect(forged.status).toBe(403);
  });

  it("ignores out-of-order deliveries older than the applied state", async () => {
    await resetStudio();
    const newer = await sendPolarWebhook(
      JSON.stringify(subscriptionEvent({ modified_at: "2026-02-01T00:00:00Z", status: "active" })),
    );
    expect(newer.status).toBe(202);

    const stale = await sendPolarWebhook(
      JSON.stringify(
        subscriptionEvent({
          modified_at: "2026-01-15T00:00:00Z",
          status: "canceled",
          type: "subscription.revoked",
        }),
      ),
    );
    expect(stale.status).toBe(202);
    expect(await webhookOutcome(stale.webhookId)).toBe("ignored");

    expect(await entitlementRow()).toMatchObject({
      plan_tier: "pro",
      subscription_status: "active",
    });

    const revoked = await sendPolarWebhook(
      JSON.stringify(
        subscriptionEvent({
          modified_at: "2026-03-01T00:00:00Z",
          status: "canceled",
          type: "subscription.revoked",
        }),
      ),
    );
    expect(revoked.status).toBe(202);
    expect(await entitlementRow()).toMatchObject({
      max_daily_publishes: 10,
      plan_tier: "free",
      subscription_status: "canceled",
    });
  });

  it("acks unhandled event types and disables every billing surface in selfhost", async () => {
    await resetStudio();
    const orderPaid = await sendPolarWebhook(
      JSON.stringify({
        api_version: "2026-10",
        data: { id: "order_1" },
        timestamp: "2026-01-10T00:00:00Z",
        type: "order.paid",
      }),
    );
    expect(orderPaid.status).toBe(202);
    expect(await webhookOutcome(orderPaid.webhookId)).toBe("ignored");

    expect((await sendPolarWebhook(JSON.stringify(subscriptionEvent()), selfhostEnv)).status).toBe(
      404,
    );

    const checkout = await api(
      `/api/v1/workspaces/${organizationId}/billing/checkout`,
      selfhostEnv,
      {
        body: { plan_tier: "pro" },
        idempotencyKey: nextKey("checkout-selfhost"),
        method: "POST",
      },
    );
    expect(checkout.status).toBe(404);
    expect(errorEnvelopeSchema.parse(checkout.body).error.code).toBe("billing_disabled");

    const portal = await api(`/api/v1/workspaces/${organizationId}/billing/portal`, selfhostEnv, {
      idempotencyKey: nextKey("portal-selfhost"),
      method: "POST",
    });
    expect(portal.status).toBe(404);
    expect(errorEnvelopeSchema.parse(portal.body).error.code).toBe("billing_disabled");

    const read = await api(`/api/v1/workspaces/${organizationId}/entitlements`, selfhostEnv);
    expect(read.body).toMatchObject({
      billing: { configured: false },
      deployment_mode: "selfhost",
    });
  });

  it("creates Polar checkout and portal sessions in cloud, replayed by idempotency key", async () => {
    await resetStudio();
    polarCalls.length = 0;

    const checkoutKey = nextKey("checkout");
    const checkout = await api(`/api/v1/workspaces/${organizationId}/billing/checkout`, cloudEnv, {
      body: { plan_tier: "pro" },
      idempotencyKey: checkoutKey,
      method: "POST",
    });
    expect(checkout.status).toBe(201);
    expect(checkout.body).toMatchObject({
      checkout_url: "https://checkout.polar.sh/checkout_test_1",
    });
    expect(polarCalls).toHaveLength(1);
    expect(polarCalls[0]?.url).toBe("https://api.polar.sh/v1/checkouts/");
    expect(polarCalls[0]?.body).toMatchObject({
      external_customer_id: organizationId,
      metadata: { meltiply_plan_tier: "pro", workspace_id: organizationId },
      products: ["prod_pro_1"],
    });

    const replay = await api(`/api/v1/workspaces/${organizationId}/billing/checkout`, cloudEnv, {
      body: { plan_tier: "pro" },
      idempotencyKey: checkoutKey,
      method: "POST",
    });
    expect(replay.status).toBe(201);
    expect(polarCalls).toHaveLength(1);

    const portal = await api(`/api/v1/workspaces/${organizationId}/billing/portal`, cloudEnv, {
      idempotencyKey: nextKey("portal"),
      method: "POST",
    });
    expect(portal.status).toBe(201);
    expect(portal.body).toMatchObject({
      customer_portal_url: "https://polar.sh/portal/session_test_1",
    });
    expect(polarCalls[1]?.url).toBe("https://api.polar.sh/v1/customer-sessions/");
    expect(polarCalls[1]?.body).toMatchObject({ external_customer_id: organizationId });

    polarCustomerSessionStatus = 404;
    const missingCustomer = await api(
      `/api/v1/workspaces/${organizationId}/billing/portal`,
      cloudEnv,
      {
        idempotencyKey: nextKey("portal-missing"),
        method: "POST",
      },
    );
    polarCustomerSessionStatus = 201;
    expect(missingCustomer.status).toBe(409);
    expect(errorEnvelopeSchema.parse(missingCustomer.body).error.code).toBe(
      "billing_customer_not_found",
    );

    const unconfigured = await api(
      `/api/v1/workspaces/${organizationId}/billing/checkout`,
      unconfiguredCloudEnv,
      {
        body: { plan_tier: "team" },
        idempotencyKey: nextKey("checkout-unconfigured"),
        method: "POST",
      },
    );
    expect(unconfigured.status).toBe(503);
    expect(errorEnvelopeSchema.parse(unconfigured.body).error.code).toBe("billing_not_configured");
  });

  it("does not count rows cancelled today against the daily cap and answers 409 before 429 on retry", async () => {
    await resetStudio();

    let sequence = 200;
    async function seedDistribution(status: string): Promise<string> {
      sequence += 1;
      const suffix = String(sequence).padStart(12, "0");
      const postId = `fb000000-0000-4000-8000-${suffix}`;
      const distributionId = `fc000000-0000-4000-8000-${suffix}`;
      await systemTransaction(async (client) => {
        await client.query(
          `INSERT INTO posts (id, org_id, brand_profile_id, title, default_text, status)
           VALUES ($1, $2, $3, 'Billing probe', 'Probe text', 'active')`,
          [postId, organizationId, profileId],
        );
        await client.query(
          `INSERT INTO distributions
             (id, org_id, brand_profile_id, post_id, platform, status, attachment_ids,
              created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'threads', $5, NULL,
             now() - INTERVAL '1 day', now())`,
          [distributionId, organizationId, profileId, postId, status],
        );
      });
      return distributionId;
    }

    const cancelledYesterday = await seedDistribution("cancelled");
    const published = await seedDistribution("published");

    const read = await api(`/api/v1/workspaces/${organizationId}/entitlements`, cloudEnv);
    expect(read.body).toMatchObject({ usage: { daily_publishes_today: 1 } });
    expect(cancelledYesterday).not.toBe(published);

    await systemTransaction(async (client) => {
      await client.query(
        "UPDATE workspace_entitlements SET max_daily_publishes = 0, override_daily_publishes = NULL WHERE org_id = $1",
        [organizationId],
      );
    });
    const retry = await api(`/api/v1/distributions/${published}/retry`, cloudEnv, {
      idempotencyKey: nextKey("retry-published"),
      method: "POST",
    });
    expect(retry.status).toBe(409);
    expect(errorEnvelopeSchema.parse(retry.body).error.code).toBe("distribution_not_retryable");
  });
});
