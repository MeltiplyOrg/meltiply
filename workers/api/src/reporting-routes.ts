import { Context as EffectContext, Effect, Layer } from "effect";
import type { EffectTransactionClient } from "@meltiply/database";
import {
  reportingConfiguration,
  REPORTING_MAX_DELIVERY_BATCH,
  ReportingService,
  type ReportingCategoryStatus,
  type ReportingFeedbackState,
  type ReportingServiceShape,
  type ReportingPolicySnapshot,
} from "@meltiply/reporting";
import type { Context, Hono } from "hono";

import { auditActorFromResolved, recordWorkspaceAuditEffect } from "./audit";
import { installationOwnerGuard, requireActor } from "./authorization";
import { runBackgroundContinuation } from "./background-continuation";
import * as reporting from "./contract/reporting";
import { VerbatimJson } from "./contract/operation";
import { registerMutation, registerQuery } from "./contract/register";
import type { ApiWorkerEnv, ApiWorkerEnvironment } from "./env";
import { hashIdempotencyRequestEffect } from "./idempotency";
import { idempotentInstallationMutation } from "./idempotent-mutation";
import { reportingLayer, type ReportingDependencies } from "./reporting-layer";

interface CategoryBody {
  decision_at: string | null;
  effective: boolean;
  interval_started_at: string | null;
  reason: ReportingCategoryStatus["reason"];
  requested: boolean;
}

interface PolicyBody {
  categories: { diagnostics: CategoryBody; usage: CategoryBody };
  destination_configured: boolean;
  disclosure_version: number;
  installation_reporting_id: string | null;
  operator_forced_off: boolean;
  owner_can_change: boolean;
}

interface FeedbackBody {
  delivery_status: ReportingFeedbackState["deliveryStatus"];
  discovery_source: ReportingFeedbackState["discoverySource"];
  shared: boolean;
  submitted_at: string | null;
}

interface DiagnosticBody {
  accepted: boolean;
  reason: "category_disabled" | "queued";
}

function categoryBody(status: ReportingCategoryStatus): CategoryBody {
  return {
    decision_at: status.decidedAt,
    effective: status.effective,
    interval_started_at: status.intervalStartedAt,
    reason: status.reason,
    requested: status.requested,
  };
}

function policyBody(policy: ReportingPolicySnapshot, ownerCanChange: boolean): PolicyBody {
  return {
    categories: {
      diagnostics: categoryBody(policy.categories.diagnostics),
      usage: categoryBody(policy.categories.usage),
    },
    destination_configured: policy.destinationConfigured,
    disclosure_version: policy.disclosureVersion,
    installation_reporting_id: policy.installationReportingId,
    operator_forced_off: policy.operatorForcedOff,
    owner_can_change: ownerCanChange,
  };
}

function feedbackBody(state: ReportingFeedbackState): FeedbackBody {
  return {
    delivery_status: state.deliveryStatus,
    discovery_source: state.discoverySource,
    shared: state.shared,
    submitted_at: state.submittedAt,
  };
}

function withReporting<A, E>(
  env: ApiWorkerEnv,
  dependencies: ReportingDependencies,
  program: (service: ReportingServiceShape) => Effect.Effect<A, E>,
  client?: EffectTransactionClient,
): Effect.Effect<A, E> {
  return Layer.build(reportingLayer(env, dependencies, client)).pipe(
    Effect.flatMap((context) => program(EffectContext.get(context, ReportingService))),
    Effect.scoped,
  );
}

export function registerReportingRoutes(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: ReportingDependencies = {},
): void {
  registerQuery(app, reporting.getReportingPolicy, (c) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const policy = yield* withReporting(c.env, dependencies, (service) => service.policy);
      return policyBody(policy, actor.isInstallationOwner);
    }),
  );

  registerMutation(
    app,
    reporting.updateReportingPreferences,
    (c, { body: { diagnostics, usage }, idempotencyKey: key }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(
          JSON.stringify({ diagnostics, usage }),
        );
        const result = yield* idempotentInstallationMutation(
          c.env,
          actor.workspace.id,
          "installation.reporting.update",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const updated = yield* withReporting(
                c.env,
                dependencies,
                (service) => service.setPreferences({ diagnostics, usage }),
                client,
              );
              if (updated.changed) {
                yield* recordWorkspaceAuditEffect(client, {
                  action: "reporting.preferences_updated",
                  actor: auditActorFromResolved(actor),
                  after: {
                    diagnostics: updated.policy.categories.diagnostics.requested,
                    diagnostics_effective: updated.policy.categories.diagnostics.effective,
                    usage: updated.policy.categories.usage.requested,
                    usage_effective: updated.policy.categories.usage.effective,
                  },
                  orgId: actor.workspace.id,
                  requestId: c.get("requestId"),
                  targetId: "reporting",
                  targetType: "installation",
                });
              }
              return { body: policyBody(updated.policy, true), status: 200 };
            }),
        );
        return new VerbatimJson(result.body, result.replayed);
      }),
    undefined,
    { before: installationOwnerGuard },
  );

  registerQuery(
    app,
    reporting.getReportingFeedback,
    (c) =>
      Effect.map(
        withReporting(c.env, dependencies, (service) => service.feedbackState),
        feedbackBody,
      ),
    undefined,
    { before: installationOwnerGuard },
  );

  registerMutation(
    app,
    reporting.submitReportingFeedback,
    (c, { body: { discovery_source: source }, idempotencyKey: key }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(
          JSON.stringify({ discovery_source: source }),
        );
        const result = yield* idempotentInstallationMutation(
          c.env,
          actor.workspace.id,
          "installation.reporting.feedback",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const state = yield* withReporting(
                c.env,
                dependencies,
                (service) => service.submitFeedback(source),
                client,
              );
              if (state.shared) {
                yield* recordWorkspaceAuditEffect(client, {
                  action: "reporting.feedback_submitted",
                  actor: auditActorFromResolved(actor),
                  after: {
                    delivery_status: state.deliveryStatus,
                    discovery_source: state.discoverySource,
                  },
                  orgId: actor.workspace.id,
                  requestId: c.get("requestId"),
                  targetId: "reporting",
                  targetType: "installation",
                });
              }
              return { body: feedbackBody(state), status: 200 };
            }),
        );
        return new VerbatimJson(result.body, result.replayed);
      }),
    undefined,
    { before: installationOwnerGuard },
  );

  registerMutation(app, reporting.ingestDiagnosticReport, (c, { body }) =>
    Effect.gen(function* () {
      const queued = yield* withReporting(c.env, dependencies, (service) =>
        service.enqueueDiagnostic({
          category: body.category,
          ...(body.provider_failure_class === undefined
            ? {}
            : { failureClass: body.provider_failure_class }),
          error: { name: body.error_name ?? "Error", stack: body.error_stack },
          handled: true,
          occurredAt: new Date().toISOString(),
          operation: body.operation,
          platform: body.platform,
        }),
      );
      scheduleReportingDelivery(c, dependencies);
      return {
        replayed: false,
        value: {
          accepted: queued === "queued",
          reason: queued === "queued" ? "queued" : "category_disabled",
        } satisfies DiagnosticBody,
      };
    }),
  );
}

function scheduleReportingDelivery(
  c: Context<ApiWorkerEnvironment>,
  dependencies: ReportingDependencies,
): void {
  if (!reportingConfiguration(c.env).destination) return;
  runBackgroundContinuation(c, {
    errorCode: "reporting_delivery_failed",
    event: "reporting_delivery",
    perform: () =>
      Effect.runPromise(
        withReporting(c.env, dependencies, (service) =>
          service.deliverPending({ limit: REPORTING_MAX_DELIVERY_BATCH }),
        ),
      ),
  });
}
