import { errorMessage } from "@meltiply/domain";
import { z } from "zod";

import type { ApiWorkerEnv } from "./env";

export interface PolarSettings {
  readonly accessToken: string | null;
  readonly apiBaseUrl: string;
  readonly productProId: string | null;
  readonly productTeamId: string | null;
  readonly webhookSecret: string | null;
}

function trimmedOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

export function polarSettings(
  env: Pick<
    ApiWorkerEnv,
    | "POLAR_ACCESS_TOKEN"
    | "POLAR_API_BASE_URL"
    | "POLAR_PRODUCT_PRO_ID"
    | "POLAR_PRODUCT_TEAM_ID"
    | "POLAR_WEBHOOK_SECRET"
  >,
): PolarSettings {
  const baseUrl = trimmedOrNull(env.POLAR_API_BASE_URL) ?? "https://api.polar.sh";
  return {
    accessToken: trimmedOrNull(env.POLAR_ACCESS_TOKEN),
    apiBaseUrl: baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl,
    productProId: trimmedOrNull(env.POLAR_PRODUCT_PRO_ID),
    productTeamId: trimmedOrNull(env.POLAR_PRODUCT_TEAM_ID),
    webhookSecret: trimmedOrNull(env.POLAR_WEBHOOK_SECRET),
  };
}

export type PolarPlanTier = "pro" | "team";

export function polarProductId(settings: PolarSettings, planTier: PolarPlanTier): string | null {
  return planTier === "pro" ? settings.productProId : settings.productTeamId;
}

export function polarBillingConfigured(settings: PolarSettings): boolean {
  return Boolean(settings.accessToken && settings.productProId && settings.productTeamId);
}

export class PolarUpstreamError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
  ) {
    super(message);
    this.name = "PolarUpstreamError";
  }
}

const polarTimeoutMilliseconds = 8_000;
const polarApiVersion = "2026-10";

async function polarFetchRaw(
  settings: PolarSettings,
  method: "DELETE" | "POST",
  path: string,
  bodyJson: string | null,
  fetchFn: typeof fetch,
): Promise<Response> {
  if (!settings.accessToken) {
    throw new PolarUpstreamError(null, "Polar access token is not configured.");
  }
  try {
    return await fetchFn(`${settings.apiBaseUrl}${path}`, {
      ...(bodyJson === null ? {} : { body: bodyJson }),
      headers: {
        Authorization: `Bearer ${settings.accessToken}`,
        "Content-Type": "application/json",
        "Polar-Version": polarApiVersion,
      },
      method,
      signal: AbortSignal.timeout(polarTimeoutMilliseconds),
    });
  } catch (cause) {
    throw new PolarUpstreamError(null, errorMessage(cause, "Polar request failed."));
  }
}

async function polarPost<Output>(
  settings: PolarSettings,
  path: string,
  bodyJson: string,
  schema: z.ZodType<Output>,
  fetchFn: typeof fetch,
): Promise<Output> {
  const response = await polarFetchRaw(settings, "POST", path, bodyJson, fetchFn);
  if (!response.ok) {
    throw new PolarUpstreamError(response.status, `Polar API responded ${response.status}.`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new PolarUpstreamError(response.status, "Polar API returned invalid JSON.");
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new PolarUpstreamError(response.status, "Polar API response was malformed.");
  }
  return parsed.data;
}

const checkoutResponseSchema = z.object({
  expires_at: z.string().nullable().optional(),
  url: z.string().min(1),
});

export interface PolarCheckout {
  readonly checkoutUrl: string;
  readonly expiresAt: string | null;
}

export async function revokePolarSubscription(
  settings: PolarSettings,
  subscriptionId: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const response = await polarFetchRaw(
    settings,
    "DELETE",
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
    null,
    fetchFn,
  );
  // Both mean there is nothing left to bill: unknown to Polar, or revoked earlier.
  if (response.ok || response.status === 404 || (await alreadyRevoked(response))) return;
  throw new PolarUpstreamError(response.status, `Polar API responded ${response.status}.`);
}

const alreadyRevokedSchema = z.object({ error: z.literal("AlreadyCanceledSubscription") });

async function alreadyRevoked(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  return alreadyRevokedSchema.safeParse(await response.json().catch(() => null)).success;
}

export async function createPolarCheckout(
  settings: PolarSettings,
  input: {
    readonly customerEmail: string;
    readonly planTier: PolarPlanTier;
    readonly productId: string;
    readonly returnUrl: string;
    readonly successUrl: string;
    readonly workspaceId: string;
  },
  fetchFn: typeof fetch,
): Promise<PolarCheckout> {
  const parsed = await polarPost(
    settings,
    "/v1/checkouts/",
    JSON.stringify({
      customer_email: input.customerEmail,
      external_customer_id: input.workspaceId,
      metadata: {
        meltiply_plan_tier: input.planTier,
        workspace_id: input.workspaceId,
      },
      products: [input.productId],
      return_url: input.returnUrl,
      success_url: input.successUrl,
    }),
    checkoutResponseSchema,
    fetchFn,
  );
  return { checkoutUrl: parsed.url, expiresAt: parsed.expires_at ?? null };
}

const customerSessionResponseSchema = z.object({
  customer_portal_url: z.string().min(1),
  expires_at: z.string().nullable().optional(),
});

export interface PolarCustomerSession {
  readonly customerPortalUrl: string;
  readonly expiresAt: string | null;
}

export async function createPolarCustomerSession(
  settings: PolarSettings,
  input: { readonly returnUrl: string; readonly workspaceId: string },
  fetchFn: typeof fetch,
): Promise<PolarCustomerSession> {
  const parsed = await polarPost(
    settings,
    "/v1/customer-sessions/",
    JSON.stringify({
      external_customer_id: input.workspaceId,
      return_url: input.returnUrl,
    }),
    customerSessionResponseSchema,
    fetchFn,
  );
  return {
    customerPortalUrl: parsed.customer_portal_url,
    expiresAt: parsed.expires_at ?? null,
  };
}
