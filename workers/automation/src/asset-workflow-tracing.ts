import {
  addNativeFollowsFromLink,
  createTraceId,
  errorDiagnostic,
  log,
  parseTraceparent,
  withNativeSpan,
  type LogContext,
} from "@meltiply/observability";
import type { ObjectStore } from "@meltiply/storage";
import { Cause, Effect, Exit, Layer } from "effect";

import { runJobProgram } from "./effect/index";
import type { AutomationEnv } from "./env";
import { toAutomationError, type AutomationError } from "./errors";
import type { AssetWorkflowPayload } from "./messages";
import { workloadSettings } from "./queue-workloads";

const assetWorkload = workloadSettings("asset-processing");

export const assetWorkflowStepConfig = {
  retries: {
    backoff: "exponential",
    delay: `${assetWorkload.retryDelay} seconds`,
    limit: assetWorkload.maxRetries,
  },
  timeout: "5 minutes",
} as const;

export const assetWorkflowProduceStepConfig = {
  retries: {
    backoff: "exponential",
    delay: `${assetWorkload.retryDelay} seconds`,
    limit: assetWorkload.maxRetries,
  },
  timeout: "20 minutes",
} as const;

export type AssetWorkflowStepConfig =
  | typeof assetWorkflowStepConfig
  | typeof assetWorkflowProduceStepConfig;

export const assetWorkflowStepNames = {
  adoptCommitted: "adopt committed rendition",
  claim: "claim asset job",
  finish: "finish asset job",
  markFailed: "mark asset failed",
  produce: "produce rendition",
  reserve: "reserve outputs",
  resolve: "resolve processing source",
  retireStaging: "retire staging",
} as const;

export interface AssetWorkflowStepRunner<R = never> {
  run<W extends Rpc.Serializable<W>>(
    name: string,
    config: AssetWorkflowStepConfig,
    step: () => Effect.Effect<W, AutomationError, R>,
  ): Effect.Effect<W, AutomationError, R>;
}

export interface AssetWorkflowOutcome {
  readonly outcome: "failed" | "processed" | "skipped";
  readonly code?: string;
  readonly message?: string;
}

export function correlationTraceId(payload: AssetWorkflowPayload): string {
  return (
    parseTraceparent(payload.traceparent)?.traceId ?? createTraceId(undefined, payload.event_id)
  );
}

export interface AssetStepContext<R> {
  readonly runner: AssetWorkflowStepRunner<R>;
  readonly env: AutomationEnv;
  readonly objectStore: ObjectStore;
  readonly payload: AssetWorkflowPayload;
  readonly instanceId: string;
  readonly eventKey: string;
  readonly logContext: LogContext;
  readonly leaseClaimed: { value: boolean };
}

export function tracedStep<R, W extends Rpc.Serializable<W>>(
  context: AssetStepContext<R>,
  name: string,
  config: AssetWorkflowStepConfig,
  step: () => Effect.Effect<W, AutomationError>,
  followLink = false,
): Effect.Effect<W, AutomationError, R> {
  const { payload, instanceId } = context;
  return context.runner.run(name, config, () =>
    Effect.tryPromise<W, AutomationError>({
      catch: toAutomationError,
      try: () =>
        withNativeSpan(
          `asset.workflow ${name}`,
          {
            "meltiply.asset_id": payload.asset_id,
            "meltiply.outbox.event_id": payload.event_id,
            "meltiply.workflow": "asset",
            "meltiply.workflow.instance_id": instanceId,
          },
          async (span) => {
            if (followLink) addNativeFollowsFromLink(span, payload.traceparent);
            const exit = await runJobProgram(step(), Layer.empty);
            if (Exit.isSuccess(exit)) return exit.value;
            throw toAutomationError(Cause.squash(exit.cause));
          },
        ),
    }),
  );
}

export function completeOutcome<R>(
  context: AssetStepContext<R>,
  outcome: AssetWorkflowOutcome,
): Effect.Effect<AssetWorkflowOutcome, never, R> {
  return Effect.sync(() => {
    log(outcome.outcome === "failed" ? "error" : "info", context.logContext, {
      asset_id: context.payload.asset_id,
      error_code: outcome.code,
      event: "asset_workflow_completed",
      job: "asset_processing",
      outcome: outcome.outcome,
      retry_class: "none",
    });
    return outcome;
  });
}

export function logAssetWorkflowFailure<R>(context: AssetStepContext<R>, cause: unknown): void {
  log("error", context.logContext, {
    asset_id: context.payload.asset_id,
    error_code: "asset_workflow_step_failed",
    event: "asset_workflow_failed",
    job: "asset_processing",
    outcome: "failed",
    retry_class: "none",
    ...errorDiagnostic(cause),
  });
}
