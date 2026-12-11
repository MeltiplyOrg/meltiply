import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";
import type { Context, Hono } from "hono";

import { CoreApiError } from "./api-errors";
import { auditActorFromResolved, recordWorkspaceAuditEffect } from "./audit";
import { requireActor, requireWorkspaceAdminEffect } from "./authorization";
import type { ResolvedActor } from "./actor-types";
import type { ApiWorkerEnvironment, Database } from "./bindings";
import { createBillingCheckout, createBillingCustomerPortal } from "./contract/entitlements";
import { VerbatimJson } from "./contract/operation";
import { registerMutation } from "./contract/register";
import { applicationOrigin, deploymentSettings } from "./env";
import { hashIdempotencyRequestEffect } from "./idempotency";
import { idempotentInstallationMutation } from "./idempotent-mutation";
import {
  createPolarCheckout,
  createPolarCustomerSession,
  polarProductId,
  polarSettings,
  PolarUpstreamError,
  type PolarSettings,
} from "./polar";
import { registerPolarWebhookRoute } from "./polar-webhook-routes";

const billingSettingsPath = "/settings/billing";

export interface BillingRouteDependencies {
  readonly polarFetch?: typeof fetch;
}

function requireBillingWorkspace(
  c: Context<ApiWorkerEnvironment>,
  workspaceId: string,
): Effect.Effect<void, CoreApiError> {
  return Effect.gen(function* () {
    const actor = requireActor(c);
    yield* requireWorkspaceAdminEffect(actor);
    if (workspaceId !== actor.workspace.id) {
      return yield* Effect.fail(
        new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
      );
    }
  });
}

function requireCloudBilling(c: Context<ApiWorkerEnvironment>): PolarSettings | CoreApiError {
  const settings = polarSettings(c.env);
  if (deploymentSettings(c.env).mode !== "cloud") {
    return new CoreApiError(404, "billing_disabled", "Billing is not available here.");
  }
  return settings;
}

function billingOrigin(c: Context<ApiWorkerEnvironment>): string | CoreApiError {
  try {
    return applicationOrigin(c.env);
  } catch {
    return new CoreApiError(503, "billing_not_configured", "Hosted billing is not configured.");
  }
}

function polarFailure(
  cause: unknown,
  options: { readonly notFoundCode?: string; readonly notFoundStatus?: number } = {},
): CoreApiError {
  if (cause instanceof PolarUpstreamError) {
    if (cause.status === 404 && options.notFoundCode) {
      return new CoreApiError(
        options.notFoundStatus ?? 502,
        options.notFoundCode,
        "The billing provider could not find this workspace billing record.",
      );
    }
  }
  return new CoreApiError(
    502,
    "polar_api_error",
    "The billing provider request failed. Try again later.",
  );
}

interface PreparedBilling {
  readonly actor: ResolvedActor;
  readonly origin: string;
  readonly settings: PolarSettings;
}

function prepareBilling(
  c: Context<ApiWorkerEnvironment>,
  workspaceId: string,
): Effect.Effect<PreparedBilling, CoreApiError> {
  return Effect.gen(function* () {
    const actor = requireActor(c);
    yield* requireBillingWorkspace(c, workspaceId);
    const settingsOrError = requireCloudBilling(c);
    if (settingsOrError instanceof CoreApiError) return yield* Effect.fail(settingsOrError);
    const originOrError = billingOrigin(c);
    if (originOrError instanceof CoreApiError) return yield* Effect.fail(originOrError);
    return { actor, origin: originOrError, settings: settingsOrError };
  });
}

interface BillingCallOptions<Value> {
  readonly auditAction: string;
  readonly auditAfter: Readonly<Record<string, string>> | undefined;
  readonly call: () => Effect.Effect<Value, CoreApiError>;
  readonly hashInput: string;
  readonly idempotencyKey: string;
  readonly operation: string;
}

function runIdempotentBillingCall<Value>(
  c: Context<ApiWorkerEnvironment>,
  prepared: PreparedBilling,
  options: BillingCallOptions<Value>,
): Effect.Effect<VerbatimJson, CoreApiError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const requestHash = yield* hashIdempotencyRequestEffect(options.hashInput);
    const result = yield* idempotentInstallationMutation(
      prepared.actor.workspace.id,
      options.operation,
      options.idempotencyKey,
      requestHash,
      (client) =>
        Effect.gen(function* () {
          const value = yield* options.call();
          yield* recordWorkspaceAuditEffect(client, {
            action: options.auditAction,
            actor: auditActorFromResolved(prepared.actor),
            after: options.auditAfter,
            orgId: prepared.actor.workspace.id,
            requestId: c.get("requestId"),
            targetId: prepared.actor.workspace.id,
            targetType: "workspace",
          });
          return { body: value, status: 201 };
        }),
    );
    return new VerbatimJson(result.body, result.replayed);
  });
}

function registerBillingCheckoutRoute(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: BillingRouteDependencies,
): void {
  registerMutation(app, createBillingCheckout, (c, { body, idempotencyKey: key, params }) =>
    Effect.gen(function* () {
      const prepared = yield* prepareBilling(c, params.workspaceId);
      const productId = polarProductId(prepared.settings, body.plan_tier);
      if (!prepared.settings.accessToken || !productId) {
        return yield* Effect.fail(
          new CoreApiError(503, "billing_not_configured", "Hosted billing is not configured."),
        );
      }
      const fetchFn = dependencies.polarFetch ?? fetch;
      return yield* runIdempotentBillingCall(c, prepared, {
        auditAction: "billing.checkout_created",
        auditAfter: { plan_tier: body.plan_tier },
        hashInput: JSON.stringify({ planTier: body.plan_tier, workspaceId: params.workspaceId }),
        idempotencyKey: key,
        operation: "billing.checkout",
        call: () =>
          Effect.tryPromise({
            catch: (cause: unknown) =>
              polarFailure(cause, { notFoundCode: "billing_not_configured", notFoundStatus: 503 }),
            try: () =>
              createPolarCheckout(
                prepared.settings,
                {
                  customerEmail: prepared.actor.email,
                  planTier: body.plan_tier,
                  productId,
                  returnUrl: `${prepared.origin}${billingSettingsPath}`,
                  successUrl: `${prepared.origin}${billingSettingsPath}?checkout_id={CHECKOUT_ID}`,
                  workspaceId: params.workspaceId,
                },
                fetchFn,
              ),
          }).pipe(
            Effect.map(
              (checkout) =>
                ({ checkout_url: checkout.checkoutUrl, expires_at: checkout.expiresAt }) as const,
            ),
          ),
      });
    }),
  );
}

function registerBillingPortalRoute(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: BillingRouteDependencies,
): void {
  registerMutation(app, createBillingCustomerPortal, (c, { idempotencyKey: key, params }) =>
    Effect.gen(function* () {
      const prepared = yield* prepareBilling(c, params.workspaceId);
      if (!prepared.settings.accessToken) {
        return yield* Effect.fail(
          new CoreApiError(503, "billing_not_configured", "Hosted billing is not configured."),
        );
      }
      const fetchFn = dependencies.polarFetch ?? fetch;
      return yield* runIdempotentBillingCall(c, prepared, {
        auditAction: "billing.portal_session_created",
        auditAfter: undefined,
        hashInput: JSON.stringify({ workspaceId: params.workspaceId }),
        idempotencyKey: key,
        operation: "billing.portal",
        call: () =>
          Effect.tryPromise({
            catch: (cause: unknown) =>
              polarFailure(cause, {
                notFoundCode: "billing_customer_not_found",
                notFoundStatus: 409,
              }),
            try: () =>
              createPolarCustomerSession(
                prepared.settings,
                {
                  returnUrl: `${prepared.origin}${billingSettingsPath}`,
                  workspaceId: params.workspaceId,
                },
                fetchFn,
              ),
          }).pipe(
            Effect.map(
              (session) =>
                ({
                  customer_portal_url: session.customerPortalUrl,
                  expires_at: session.expiresAt,
                }) as const,
            ),
          ),
      });
    }),
  );
}

export function registerBillingRoutes(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: BillingRouteDependencies = {},
): void {
  registerBillingCheckoutRoute(app, dependencies);
  registerBillingPortalRoute(app, dependencies);
  registerPolarWebhookRoute(app);
}
