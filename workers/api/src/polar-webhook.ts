import {
  entitlementLimitsForPlanTier,
  isUuid,
  type WorkspaceEntitlementLimits,
  type WorkspacePlanTier,
  type WorkspaceSubscriptionStatus,
} from "@meltiply/domain";
import { z } from "zod";

import type { PolarPlanTier, PolarSettings } from "./polar";

// Polar signs deliveries with Standard Webhooks: HMAC-SHA256 over
// "{webhook-id}.{webhook-timestamp}.{raw-body}". Secrets generated on or
// after 2026-09-08 use the standard scheme (key = base64-decoded bytes after
// the whsec_ prefix); older secrets use the UTF-8 bytes of the full whsec_
// string as the key. Both are tried, matching the Polar SDKs.
const webhookTimestampToleranceSeconds = 300;

function decodeBase64Bytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);
  } catch {
    return null;
  }
}

function timingSafeBytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

async function hmacSha256(key: Uint8Array<ArrayBuffer>, message: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(message));
  return new Uint8Array(signature);
}

function webhookCandidateKeys(secret: string): Uint8Array<ArrayBuffer>[] {
  const keys: Uint8Array<ArrayBuffer>[] = [];
  if (secret.startsWith("whsec_")) {
    const decoded = decodeBase64Bytes(secret.slice("whsec_".length));
    if (decoded && decoded.length > 0) keys.push(decoded);
  }
  keys.push(new TextEncoder().encode(secret));
  return keys;
}

export async function verifyPolarWebhookSignature(
  secret: string,
  headers: {
    readonly signature: string | null;
    readonly timestamp: string | null;
    readonly webhookId: string | null;
  },
  rawBody: string,
  nowSeconds: number = Date.now() / 1000,
): Promise<boolean> {
  const webhookId = headers.webhookId?.trim() ?? "";
  const timestamp = headers.timestamp?.trim() ?? "";
  const signatureHeader = headers.signature?.trim() ?? "";
  if (!webhookId || !timestamp || !signatureHeader) return false;
  const timestampSeconds = Number(timestamp);
  if (!Number.isInteger(timestampSeconds)) return false;
  if (Math.abs(nowSeconds - timestampSeconds) > webhookTimestampToleranceSeconds) return false;
  const presented = signatureHeader
    .split(/\s+/)
    .filter((entry) => entry.startsWith("v1,"))
    .map((entry) => decodeBase64Bytes(entry.slice("v1,".length)))
    .filter((bytes): bytes is Uint8Array<ArrayBuffer> => bytes !== null);
  if (presented.length === 0) return false;
  const signedContent = `${webhookId}.${timestamp}.${rawBody}`;
  for (const key of webhookCandidateKeys(secret)) {
    const expected = await hmacSha256(key, signedContent);
    if (presented.some((candidate) => timingSafeBytesEqual(candidate, expected))) return true;
  }
  return false;
}

const subscriptionMetadataSchema = z.looseObject({
  meltiply_plan_tier: z.string().optional(),
  workspace_id: z.string().optional(),
});

const productMetadataSchema = z.looseObject({
  meltiply_plan_tier: z.string().optional(),
});

const subscriptionCustomerSchema = z.object({
  external_id: z.string().nullable().optional(),
  id: z.string().optional(),
});

const subscriptionProductSchema = z.object({
  id: z.string().optional(),
  metadata: productMetadataSchema.optional(),
});

const polarSubscriptionSchema = z.object({
  cancel_at_period_end: z.boolean(),
  current_period_end: z.string().nullable(),
  current_period_start: z.string().nullable(),
  customer: subscriptionCustomerSchema.optional(),
  customer_id: z.string().min(1),
  id: z.string().min(1),
  metadata: subscriptionMetadataSchema.optional(),
  modified_at: z.string().nullable().optional(),
  product: subscriptionProductSchema.optional(),
  product_id: z.string().min(1),
  status: z.string().min(1),
});

type PolarSubscription = z.infer<typeof polarSubscriptionSchema>;

const polarCustomerSchema = z.object({
  external_id: z.string().nullable().optional(),
  id: z.string().min(1),
  modified_at: z.string().nullable().optional(),
});

type PolarCustomer = z.infer<typeof polarCustomerSchema>;

const polarWebhookEnvelopeSchema = z.object({
  data: z.unknown(),
  timestamp: z.string().min(1),
  type: z.string().min(1),
});

type PolarWebhookEvent =
  | { readonly customer: PolarCustomer; readonly kind: "customer_deleted" }
  | { readonly kind: "subscription"; readonly subscription: PolarSubscription }
  | { readonly kind: "unhandled" };

export interface ParsedPolarWebhook {
  readonly event: PolarWebhookEvent;
  readonly eventType: string;
  readonly timestamp: string;
  readonly workspaceId: string | null;
}

function uuidOrNull(value: string | null | undefined): string | null {
  return value && isUuid(value) ? value : null;
}

export function polarSubscriptionWorkspaceId(subscription: PolarSubscription): string | null {
  return (
    uuidOrNull(subscription.metadata?.workspace_id) ??
    uuidOrNull(subscription.customer?.external_id)
  );
}

export function parsePolarWebhookBody(rawBody: string): ParsedPolarWebhook | null {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const envelope = polarWebhookEnvelopeSchema.safeParse(payload);
  if (!envelope.success) return null;
  const { data, timestamp, type } = envelope.data;
  if (type.startsWith("subscription.")) {
    const subscription = polarSubscriptionSchema.safeParse(data);
    if (!subscription.success) return null;
    return {
      event: { kind: "subscription", subscription: subscription.data },
      eventType: type,
      timestamp,
      workspaceId: polarSubscriptionWorkspaceId(subscription.data),
    };
  }
  if (type === "customer.deleted") {
    const customer = polarCustomerSchema.safeParse(data);
    if (!customer.success) return null;
    return {
      event: { customer: customer.data, kind: "customer_deleted" },
      eventType: type,
      timestamp,
      workspaceId: uuidOrNull(customer.data.external_id),
    };
  }
  return { event: { kind: "unhandled" }, eventType: type, timestamp, workspaceId: null };
}

function planTierFromMetadataValue(value: string | undefined): PolarPlanTier | null {
  return value === "pro" || value === "team" ? value : null;
}

interface PolarMetadataTierInput {
  readonly metadata: z.infer<typeof subscriptionMetadataSchema> | undefined;
  readonly productId: string;
  readonly productMetadata: z.infer<typeof productMetadataSchema> | undefined;
}

function resolvePolarPlanTier(
  settings: PolarSettings,
  input: PolarMetadataTierInput,
): PolarPlanTier | null {
  const fromSubscriptionMetadata = planTierFromMetadataValue(input.metadata?.meltiply_plan_tier);
  if (fromSubscriptionMetadata) return fromSubscriptionMetadata;
  if (settings.productProId && input.productId === settings.productProId) return "pro";
  if (settings.productTeamId && input.productId === settings.productTeamId) return "team";
  return planTierFromMetadataValue(input.productMetadata?.meltiply_plan_tier);
}

export interface PolarEntitlementSnapshot {
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodEnd: string | null;
  readonly currentPeriodStart: string | null;
  readonly customerId: string;
  readonly eventAt: string;
  readonly limits: WorkspaceEntitlementLimits;
  readonly planTier: WorkspacePlanTier;
  readonly subscriptionId: string | null;
  readonly subscriptionStatus: WorkspaceSubscriptionStatus;
}

function mappedPolarStatus(
  status: string,
  tier: PolarPlanTier,
): { planTier: WorkspacePlanTier; subscriptionStatus: WorkspaceSubscriptionStatus } | null {
  switch (status) {
    case "active":
      return { planTier: tier, subscriptionStatus: "active" };
    case "trialing":
      return { planTier: tier, subscriptionStatus: "trialing" };
    case "past_due":
      return { planTier: tier, subscriptionStatus: "past_due" };
    case "paused":
      return { planTier: "free", subscriptionStatus: "paused" };
    case "canceled":
    case "trial_ended":
      return { planTier: "free", subscriptionStatus: "canceled" };
    case "unpaid":
      return { planTier: "free", subscriptionStatus: "past_due" };
    case "incomplete":
    case "incomplete_expired":
      return { planTier: "free", subscriptionStatus: "none" };
    default:
      return null;
  }
}

export function entitlementSnapshotFromSubscription(
  settings: PolarSettings,
  subscription: PolarSubscription,
  envelopeTimestamp: string,
): PolarEntitlementSnapshot | null {
  const tier = resolvePolarPlanTier(settings, {
    metadata: subscription.metadata,
    productId: subscription.product_id,
    productMetadata: subscription.product?.metadata,
  });
  if (!tier) return null;
  const mapped = mappedPolarStatus(subscription.status, tier);
  if (!mapped) return null;
  return {
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    currentPeriodEnd: subscription.current_period_end,
    currentPeriodStart: subscription.current_period_start,
    customerId: subscription.customer_id,
    eventAt: subscription.modified_at ?? envelopeTimestamp,
    limits: entitlementLimitsForPlanTier(mapped.planTier),
    planTier: mapped.planTier,
    subscriptionId: subscription.id,
    subscriptionStatus: mapped.subscriptionStatus,
  };
}

export function entitlementSnapshotFromCustomerDeleted(
  customer: PolarCustomer,
  envelopeTimestamp: string,
): PolarEntitlementSnapshot {
  return {
    cancelAtPeriodEnd: false,
    currentPeriodEnd: null,
    currentPeriodStart: null,
    customerId: customer.id,
    eventAt: customer.modified_at ?? envelopeTimestamp,
    limits: entitlementLimitsForPlanTier("free"),
    planTier: "free",
    subscriptionId: null,
    subscriptionStatus: "none",
  };
}
