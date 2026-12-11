import { createHmac } from "node:crypto";

import { entitlementLimitsForPlanTier } from "@meltiply/domain";
import { describe, expect, it } from "vite-plus/test";

import { polarSettings } from "../src/polar";
import {
  entitlementSnapshotFromSubscription,
  parsePolarWebhookBody,
  polarSubscriptionWorkspaceId,
  verifyPolarWebhookSignature,
} from "../src/polar-webhook";

const workspaceId = "f8000000-0000-4000-8000-000000000001";
const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const webhookId = "evt_test_1";
const timestamp = "1767225600";
const rawBody = JSON.stringify({ type: "subscription.active", data: { id: "sub_1" } });

function signStandard(id: string, ts: string, body: string): string {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  return `v1,${signature}`;
}

function signLegacy(id: string, ts: string, body: string): string {
  const signature = createHmac("sha256", secret).update(`${id}.${ts}.${body}`).digest("base64");
  return `v1,${signature}`;
}

const settings = polarSettings({
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_PRODUCT_PRO_ID: "prod_pro_1",
  POLAR_PRODUCT_TEAM_ID: "prod_team_1",
  POLAR_WEBHOOK_SECRET: secret,
});

interface SubscriptionOverrides {
  cancel_at_period_end?: boolean;
  customer_external_id?: string | null;
  metadata?: { meltiply_plan_tier?: string; workspace_id?: string };
  modified_at?: string;
  product_id?: string;
  product_metadata?: { meltiply_plan_tier?: string };
  status?: string;
}

function subscriptionPayload(overrides: SubscriptionOverrides = {}) {
  return {
    api_version: "2026-10",
    data: {
      cancel_at_period_end: overrides.cancel_at_period_end ?? false,
      created_at: "2026-01-01T00:00:00Z",
      current_period_end: "2026-02-01T00:00:00Z",
      current_period_start: "2026-01-01T00:00:00Z",
      customer: {
        external_id:
          "customer_external_id" in overrides ? overrides.customer_external_id : workspaceId,
        id: "cus_1",
      },
      customer_id: "cus_1",
      id: "sub_1",
      metadata: overrides.metadata ?? { workspace_id: workspaceId },
      modified_at: overrides.modified_at ?? "2026-01-10T00:00:00Z",
      product: {
        id: overrides.product_id ?? "prod_pro_1",
        metadata: overrides.product_metadata ?? {},
      },
      product_id: overrides.product_id ?? "prod_pro_1",
      status: overrides.status ?? "active",
    },
    timestamp: overrides.modified_at ?? "2026-01-10T00:00:00Z",
    type: "subscription.updated",
  };
}

function snapshotOf(overrides: SubscriptionOverrides = {}) {
  const parsed = parsePolarWebhookBody(JSON.stringify(subscriptionPayload(overrides)));
  if (!parsed || parsed.event.kind !== "subscription")
    throw new Error("expected subscription event");
  return {
    parsed,
    snapshot: entitlementSnapshotFromSubscription(
      settings,
      parsed.event.subscription,
      parsed.timestamp,
    ),
  };
}

describe("plan limits", () => {
  it("free and trial keep the migration 039 defaults; pro and team are the hosted placeholders", () => {
    expect(entitlementLimitsForPlanTier("free")).toEqual({
      maxConnectedAccounts: 2,
      maxDailyPublishes: 10,
      maxStorageBytes: 268_435_456,
    });
    expect(entitlementLimitsForPlanTier("trial")).toEqual(entitlementLimitsForPlanTier("free"));
    expect(entitlementLimitsForPlanTier("pro")).toEqual({
      maxConnectedAccounts: 10,
      maxDailyPublishes: 100,
      maxStorageBytes: 5_368_709_120,
    });
    expect(entitlementLimitsForPlanTier("team")).toEqual({
      maxConnectedAccounts: 30,
      maxDailyPublishes: 500,
      maxStorageBytes: 26_843_545_600,
    });
  });
});

describe("Polar webhook signature verification", () => {
  const nowSeconds = Number(timestamp) + 60;

  it("accepts the Standard Webhooks scheme and the legacy scheme", async () => {
    const headers = (signature: string) => ({ signature, timestamp, webhookId });
    await expect(
      verifyPolarWebhookSignature(
        secret,
        headers(signStandard(webhookId, timestamp, rawBody)),
        rawBody,
        nowSeconds,
      ),
    ).resolves.toBe(true);
    await expect(
      verifyPolarWebhookSignature(
        secret,
        headers(signLegacy(webhookId, timestamp, rawBody)),
        rawBody,
        nowSeconds,
      ),
    ).resolves.toBe(true);
  });

  it("rejects tampered bodies, wrong ids, stale timestamps, and missing headers", async () => {
    const good = signStandard(webhookId, timestamp, rawBody);
    await expect(
      verifyPolarWebhookSignature(
        secret,
        { signature: good, timestamp, webhookId },
        `${rawBody} `,
        nowSeconds,
      ),
    ).resolves.toBe(false);
    await expect(
      verifyPolarWebhookSignature(
        secret,
        { signature: signStandard("evt_other", timestamp, rawBody), timestamp, webhookId },
        rawBody,
        nowSeconds,
      ),
    ).resolves.toBe(false);
    await expect(
      verifyPolarWebhookSignature(
        secret,
        { signature: good, timestamp, webhookId },
        rawBody,
        Number(timestamp) + 301,
      ),
    ).resolves.toBe(false);
    await expect(
      verifyPolarWebhookSignature(
        secret,
        { signature: good, timestamp: null, webhookId },
        rawBody,
        nowSeconds,
      ),
    ).resolves.toBe(false);
    await expect(
      verifyPolarWebhookSignature(
        secret,
        { signature: null, timestamp, webhookId },
        rawBody,
        nowSeconds,
      ),
    ).resolves.toBe(false);
  });
});

describe("Polar subscription entitlement mapping", () => {
  it("maps an active pro subscription to pro limits", () => {
    const { snapshot } = snapshotOf();
    expect(snapshot).toMatchObject({
      cancelAtPeriodEnd: false,
      customerId: "cus_1",
      limits: { maxConnectedAccounts: 10, maxDailyPublishes: 100, maxStorageBytes: 5_368_709_120 },
      planTier: "pro",
      subscriptionId: "sub_1",
      subscriptionStatus: "active",
    });
  });

  it("keeps pro access when cancel_at_period_end is set on an active subscription", () => {
    const { snapshot } = snapshotOf({ cancel_at_period_end: true });
    expect(snapshot).toMatchObject({
      cancelAtPeriodEnd: true,
      planTier: "pro",
      subscriptionStatus: "active",
    });
  });

  it("maps a canceled subscription back to free limits", () => {
    const { snapshot } = snapshotOf({ status: "canceled" });
    expect(snapshot).toMatchObject({
      limits: { maxConnectedAccounts: 2, maxDailyPublishes: 10 },
      planTier: "free",
      subscriptionStatus: "canceled",
    });
  });

  it("keeps plan limits while past due, drops to free while paused", () => {
    expect(snapshotOf({ status: "past_due" }).snapshot).toMatchObject({
      planTier: "pro",
      subscriptionStatus: "past_due",
    });
    expect(snapshotOf({ status: "paused" }).snapshot).toMatchObject({
      limits: { maxConnectedAccounts: 2 },
      planTier: "free",
      subscriptionStatus: "paused",
    });
  });

  it("falls back to subscription metadata when the product is not configured", () => {
    const { snapshot } = snapshotOf({
      metadata: { meltiply_plan_tier: "team", workspace_id: workspaceId },
      product_id: "prod_unconfigured",
    });
    expect(snapshot).toMatchObject({ planTier: "team" });
  });

  it("prefers the charged product id over stale subscription metadata after a plan switch", () => {
    const { snapshot } = snapshotOf({
      metadata: { meltiply_plan_tier: "team", workspace_id: workspaceId },
      product_id: "prod_pro_1",
    });
    expect(snapshot).toMatchObject({ planTier: "pro" });
  });

  it("returns no snapshot for an unconfigured product without metadata", () => {
    expect(snapshotOf({ metadata: {}, product_id: "prod_unconfigured" }).snapshot).toBeNull();
  });

  it("fails closed to free limits for an unknown subscription status", () => {
    expect(snapshotOf({ status: "some_future_status" }).snapshot).toMatchObject({
      limits: { maxConnectedAccounts: 2, maxDailyPublishes: 10 },
      planTier: "free",
      subscriptionStatus: "none",
    });
  });

  it("resolves the workspace from metadata, falling back to the customer external id", () => {
    const withMetadata = snapshotOf();
    if (withMetadata.parsed.event.kind !== "subscription") throw new Error("expected subscription");
    expect(polarSubscriptionWorkspaceId(withMetadata.parsed.event.subscription)).toBe(workspaceId);

    const otherWorkspace = "f8000000-0000-4000-8000-000000000099";
    const fallback = snapshotOf({
      customer_external_id: otherWorkspace,
      metadata: { workspace_id: "not-a-uuid" },
    });
    if (fallback.parsed.event.kind !== "subscription") throw new Error("expected subscription");
    expect(polarSubscriptionWorkspaceId(fallback.parsed.event.subscription)).toBe(otherWorkspace);

    const unresolved = snapshotOf({ customer_external_id: null, metadata: {} });
    if (unresolved.parsed.event.kind !== "subscription") throw new Error("expected subscription");
    expect(polarSubscriptionWorkspaceId(unresolved.parsed.event.subscription)).toBeNull();
  });
});
