import { ensureWorkspaceEntitlement } from "@meltiply/database/entitlements";
import type { EffectTransactionClient } from "@meltiply/database";
import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";
import type { Context, Hono } from "hono";

import { CoreApiError } from "./api-errors";
import type { ApiWorkerEnvironment, Database } from "./bindings";
import { registerRawWebhookPost } from "./contract/register";
import { sha256Hex } from "./crypto";
import { withSystemTransactionEffect } from "./database";
import { runRouteEffect } from "./effect/runtime";
import { deploymentSettings } from "./env";
import { polarSettings, type PolarSettings } from "./polar";
import {
  entitlementSnapshotFromCustomerDeleted,
  entitlementSnapshotFromSubscription,
  parsePolarWebhookBody,
  verifyPolarWebhookSignature,
  type ParsedPolarWebhook,
  type PolarEntitlementSnapshot,
} from "./polar-webhook";

interface PolarWebhookApplication {
  readonly customerDeleted: boolean;
  readonly eventType: string;
  readonly payloadHash: string;
  readonly snapshot: PolarEntitlementSnapshot | null;
  readonly webhookId: string;
  readonly workspaceId: string | null;
}

function applyPolarWebhook(
  input: PolarWebhookApplication,
): Effect.Effect<void, CoreApiError | DatabaseError, Database> {
  return withSystemTransactionEffect((client) =>
    Effect.gen(function* () {
      const claimed = yield* client.query(
        `INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, outcome)
         VALUES ('polar', $1, $2, $3, 'processing')
         ON CONFLICT (provider, event_id) DO NOTHING
         RETURNING id`,
        [input.webhookId, input.eventType, input.payloadHash],
      );
      if (!claimed.rows[0]) return;
      let outcome = "ignored";
      if (input.snapshot && input.workspaceId) {
        outcome = yield* applyPolarSnapshot(client, {
          ...input,
          snapshot: input.snapshot,
          workspaceId: input.workspaceId,
        });
      }
      yield* client.query(
        `UPDATE webhook_events SET outcome = $2, processed_at = now(), updated_at = now()
         WHERE provider = 'polar' AND event_id = $1`,
        [input.webhookId, outcome],
      );
    }),
  );
}

function applyPolarSnapshot(
  client: EffectTransactionClient,
  input: PolarWebhookApplication & {
    readonly snapshot: PolarEntitlementSnapshot;
    readonly workspaceId: string;
  },
): Effect.Effect<string, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    const organization = yield* client.query<{ id: string }>(
      "SELECT id FROM organizations WHERE id = $1",
      [input.workspaceId],
    );
    if (!organization.rows[0]) return "ignored";
    yield* ensureWorkspaceEntitlement(client, input.workspaceId);
    const locked = yield* client.query<{
      polar_customer_id: string | null;
      polar_last_event_at: Date | string | null;
    }>(
      `SELECT polar_customer_id, polar_last_event_at
       FROM workspace_entitlements WHERE org_id = $1 FOR UPDATE`,
      [input.workspaceId],
    );
    const current = locked.rows[0];
    const snapshot = input.snapshot;
    const eventInstant = new Date(snapshot.eventAt);
    const lastEventAt = current?.polar_last_event_at ? new Date(current.polar_last_event_at) : null;
    const stale = lastEventAt !== null && eventInstant.getTime() < lastEventAt.getTime();
    const customerMismatch =
      input.customerDeleted &&
      current?.polar_customer_id !== null &&
      current?.polar_customer_id !== undefined &&
      current.polar_customer_id !== snapshot.customerId;
    if (stale || customerMismatch || Number.isNaN(eventInstant.getTime())) return "ignored";
    yield* client.query(
      `UPDATE workspace_entitlements
       SET plan_tier = $2, subscription_status = $3,
           max_connected_accounts = $4, max_daily_publishes = $5,
           max_storage_bytes = $6,
           polar_customer_id = $7, polar_subscription_id = $8,
           polar_current_period_start = $9, polar_current_period_end = $10,
           polar_cancel_at_period_end = $11, polar_last_event_at = $12,
           updated_at = now()
       WHERE org_id = $1`,
      [
        input.workspaceId,
        snapshot.planTier,
        snapshot.subscriptionStatus,
        snapshot.limits.maxConnectedAccounts,
        snapshot.limits.maxDailyPublishes,
        snapshot.limits.maxStorageBytes,
        snapshot.customerId,
        snapshot.subscriptionId,
        snapshot.currentPeriodStart,
        snapshot.currentPeriodEnd,
        snapshot.cancelAtPeriodEnd,
        snapshot.eventAt,
      ],
    );
    return "processed";
  });
}

interface PolarWebhookSnapshot {
  readonly customerDeleted: boolean;
  readonly snapshot: PolarEntitlementSnapshot | null;
}

function snapshotFromParsed(
  settings: PolarSettings,
  parsed: ParsedPolarWebhook,
): PolarWebhookSnapshot {
  if (parsed.event.kind === "subscription") {
    return {
      customerDeleted: false,
      snapshot: entitlementSnapshotFromSubscription(
        settings,
        parsed.event.subscription,
        parsed.timestamp,
      ),
    };
  }
  if (parsed.event.kind === "customer_deleted") {
    return {
      customerDeleted: true,
      snapshot: entitlementSnapshotFromCustomerDeleted(parsed.event.customer, parsed.timestamp),
    };
  }
  return { customerDeleted: false, snapshot: null };
}

function handlePolarWebhook(
  c: Context<ApiWorkerEnvironment>,
  rawBody: string,
): Effect.Effect<Response, CoreApiError | DatabaseError, Database> {
  return Effect.gen(function* () {
    if (deploymentSettings(c.env).mode !== "cloud") {
      return yield* Effect.fail(
        new CoreApiError(404, "billing_disabled", "Billing is not available here."),
      );
    }
    const settings = polarSettings(c.env);
    const webhookSecret = settings.webhookSecret;
    if (!webhookSecret) {
      return yield* Effect.fail(
        new CoreApiError(503, "billing_not_configured", "Hosted billing is not configured."),
      );
    }
    const webhookId = c.req.header("webhook-id") ?? null;
    const verified = yield* Effect.promise(() =>
      verifyPolarWebhookSignature(
        webhookSecret,
        {
          signature: c.req.header("webhook-signature") ?? null,
          timestamp: c.req.header("webhook-timestamp") ?? null,
          webhookId,
        },
        rawBody,
      ),
    );
    if (!verified || !webhookId) {
      return yield* Effect.fail(
        new CoreApiError(403, "invalid_webhook_signature", "Webhook signature is invalid."),
      );
    }
    const parsed = parsePolarWebhookBody(rawBody);
    if (!parsed) {
      return yield* Effect.fail(
        new CoreApiError(400, "invalid_webhook_payload", "Webhook payload is invalid."),
      );
    }
    const { customerDeleted, snapshot } = snapshotFromParsed(settings, parsed);
    const payloadHash = yield* Effect.promise(() => sha256Hex(rawBody));
    yield* applyPolarWebhook({
      customerDeleted,
      eventType: parsed.eventType,
      payloadHash,
      snapshot,
      webhookId,
      workspaceId: parsed.workspaceId,
    });
    return c.body(null, 202);
  });
}

export function registerPolarWebhookRoute(app: Hono<ApiWorkerEnvironment>): void {
  registerRawWebhookPost(app, "/api/v1/webhooks/polar", (c, rawBody) =>
    runRouteEffect(c, handlePolarWebhook(c, rawBody)),
  );
}
