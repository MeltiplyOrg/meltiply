import type { ObjectStore } from "@meltiply/storage";
import { Cause, Effect, Exit } from "effect";

import {
  adoptCommittedRendition,
  claimAssetProcessingJob,
  finishAssetProcessingJob,
  markAssetProcessingFailed,
  produceRendition,
  profileForAsset,
  reserveOutputs,
  resolveSource,
  retireStaging,
  type AssetProcessingClaim,
  type ProcessingAsset,
  type ProcessingSource,
  type ProfileReservation,
} from "./asset-processing";
import { classifyJobError, TerminalJobError, type AutomationJobError } from "./effect/index";
import type { AutomationEnv } from "./env";
import { AutomationError, safeErrorMessage, toAutomationError } from "./errors";
import { assetWorkflowPayload, type AssetWorkflowPayload, type OutboxMessage } from "./messages";
import type { NativeProcessorProfile } from "./native-processor";

import {
  assetWorkflowProduceStepConfig,
  assetWorkflowStepConfig,
  assetWorkflowStepNames,
  completeOutcome,
  correlationTraceId,
  logAssetWorkflowFailure,
  tracedStep,
  type AssetStepContext,
  type AssetWorkflowOutcome,
  type AssetWorkflowStepConfig,
  type AssetWorkflowStepRunner,
} from "./asset-workflow-tracing";

export { assetWorkflowProduceStepConfig, assetWorkflowStepConfig, assetWorkflowStepNames };
export type { AssetWorkflowOutcome, AssetWorkflowStepConfig, AssetWorkflowStepRunner };

type StepOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly failure: { readonly code: string; readonly message: string };
    };

function stepOutcome<T>(
  effect: Effect.Effect<T, Error>,
): Effect.Effect<StepOutcome<T>, AutomationError> {
  return Effect.exit(effect).pipe(
    Effect.flatMap((exit) => {
      if (Exit.isSuccess(exit))
        return Effect.succeed<StepOutcome<T>>({ ok: true, value: exit.value });
      const cause = Cause.squash(exit.cause);
      if (cause instanceof TerminalJobError) {
        return Effect.succeed<StepOutcome<T>>({
          ok: false,
          failure: { code: cause.code, message: cause.message },
        });
      }
      return Effect.fail(toAutomationError(cause));
    }),
  );
}

function failTerminally<R>(
  context: AssetStepContext<R>,
  asset: ProcessingAsset,
  reservation: ProfileReservation | undefined,
  failure: { readonly code: string; readonly message: string },
): Effect.Effect<AssetWorkflowOutcome, AutomationError, R> {
  return Effect.gen(function* () {
    const marked = yield* tracedStep(
      context,
      assetWorkflowStepNames.markFailed,
      assetWorkflowStepConfig,
      () =>
        stepOutcome(
          markAssetProcessingFailed(context.env, context.eventKey, asset, reservation, failure),
        ),
    );
    if (!marked.ok)
      return yield* Effect.fail(new AutomationError({ message: marked.failure.message }));
    return yield* completeOutcome(context, {
      outcome: "failed",
      code: failure.code,
      message: failure.message,
    });
  });
}

function retireStagingAndFinish<R>(
  context: AssetStepContext<R>,
  asset: ProcessingAsset,
): Effect.Effect<AssetWorkflowOutcome, AutomationError, R> {
  return Effect.gen(function* () {
    const retired = yield* tracedStep(
      context,
      assetWorkflowStepNames.retireStaging,
      assetWorkflowStepConfig,
      () => stepOutcome(retireStaging(context.env, asset.id)),
    );
    if (!retired.ok)
      return yield* Effect.fail(new AutomationError({ message: retired.failure.message }));
    const finished = yield* tracedStep(
      context,
      assetWorkflowStepNames.finish,
      assetWorkflowStepConfig,
      () =>
        stepOutcome(finishAssetProcessingJob(context.env, context.eventKey, "succeeded", asset.id)),
    );
    if (!finished.ok)
      return yield* Effect.fail(new AutomationError({ message: finished.failure.message }));
    return yield* completeOutcome(context, { outcome: "processed" });
  });
}

type ClaimPhaseResult =
  | { readonly kind: "skipped" }
  | { readonly kind: "failed"; readonly outcome: AssetWorkflowOutcome }
  | { readonly kind: "claimed"; readonly asset: ProcessingAsset };

function claimPhase<R>(
  context: AssetStepContext<R>,
): Effect.Effect<ClaimPhaseResult, AutomationError, R> {
  return Effect.gen(function* () {
    const { payload, eventKey } = context;
    const claim = yield* tracedStep(
      context,
      assetWorkflowStepNames.claim,
      assetWorkflowStepConfig,
      () =>
        stepOutcome(
          claimAssetProcessingJob(context.env, eventKey, payload.asset_id, payload.organization_id),
        ).pipe(
          Effect.flatMap((result) => {
            if (!result.ok)
              return Effect.fail(new AutomationError({ message: result.failure.message }));
            if (result.value.state === "processing") {
              return Effect.fail(
                new AutomationError({ message: "job is already being processed" }),
              );
            }
            return Effect.succeed<StepOutcome<AssetProcessingClaim>>(result);
          }),
        ),
      true,
    );
    if (!claim.ok)
      return yield* Effect.fail(new AutomationError({ message: claim.failure.message }));
    if (claim.value.state !== "claimed") return { kind: "skipped" } satisfies ClaimPhaseResult;
    context.leaseClaimed.value = true;
    const asset = claim.value.asset;
    if (asset.status !== "processing") {
      const finished = yield* tracedStep(
        context,
        assetWorkflowStepNames.finish,
        assetWorkflowStepConfig,
        () => stepOutcome(finishAssetProcessingJob(context.env, eventKey, "skipped", asset.id)),
      );
      if (!finished.ok)
        return yield* Effect.fail(new AutomationError({ message: finished.failure.message }));
      return { kind: "skipped" } satisfies ClaimPhaseResult;
    }
    if (!asset.mime_type) {
      const outcome = yield* failTerminally(context, asset, undefined, {
        code: "declared_media_type_missing",
        message: "The uploaded file has no recorded media type.",
      });
      return { kind: "failed", outcome } satisfies ClaimPhaseResult;
    }
    return { kind: "claimed", asset } satisfies ClaimPhaseResult;
  });
}

type ResolvePhaseResult =
  | { readonly kind: "done"; readonly outcome: AssetWorkflowOutcome }
  | {
      readonly kind: "produce";
      readonly profile: NativeProcessorProfile;
      readonly source: ProcessingSource;
    };

function resolvePhase<R>(
  context: AssetStepContext<R>,
  asset: ProcessingAsset,
): Effect.Effect<ResolvePhaseResult, AutomationError, R> {
  return Effect.gen(function* () {
    const resolved = yield* tracedStep(
      context,
      assetWorkflowStepNames.resolve,
      assetWorkflowStepConfig,
      () =>
        stepOutcome(
          Effect.gen(function* () {
            const profile = yield* profileForAsset(asset);
            const source = yield* resolveSource(context.env, context.objectStore, asset);
            return { profile, source };
          }),
        ),
    );
    if (!resolved.ok) {
      const outcome = yield* failTerminally(context, asset, undefined, resolved.failure);
      return { kind: "done", outcome } satisfies ResolvePhaseResult;
    }
    const { profile, source } = resolved.value;
    const adopted = yield* tracedStep(
      context,
      assetWorkflowStepNames.adoptCommitted,
      assetWorkflowStepConfig,
      () => stepOutcome(adoptCommittedRendition(context.env, context.objectStore, asset, profile)),
    );
    if (!adopted.ok) {
      const outcome = yield* failTerminally(context, asset, undefined, adopted.failure);
      return { kind: "done", outcome } satisfies ResolvePhaseResult;
    }
    if (adopted.value) {
      const outcome = yield* retireStagingAndFinish(context, asset);
      return { kind: "done", outcome } satisfies ResolvePhaseResult;
    }
    return { kind: "produce", profile, source } satisfies ResolvePhaseResult;
  });
}

function producePhase<R>(
  context: AssetStepContext<R>,
  asset: ProcessingAsset,
  source: ProcessingSource,
  profile: NativeProcessorProfile,
): Effect.Effect<AssetWorkflowOutcome, AutomationError, R> {
  return Effect.gen(function* () {
    const reserved = yield* tracedStep(
      context,
      assetWorkflowStepNames.reserve,
      assetWorkflowStepConfig,
      () => stepOutcome(reserveOutputs(context.env, asset, profile)),
    );
    if (!reserved.ok) return yield* failTerminally(context, asset, undefined, reserved.failure);
    const reservation = reserved.value;
    const produced = yield* tracedStep(
      context,
      assetWorkflowStepNames.produce,
      assetWorkflowProduceStepConfig,
      () =>
        stepOutcome(
          produceRendition(context.env, context.objectStore, asset, source, reservation, profile),
        ),
    );
    if (!produced.ok) return yield* failTerminally(context, asset, reservation, produced.failure);
    return yield* retireStagingAndFinish(context, asset);
  });
}

export function runAssetProcessingSteps<R>(
  runner: AssetWorkflowStepRunner<R>,
  env: AutomationEnv,
  objectStore: ObjectStore,
  payload: AssetWorkflowPayload,
  instanceId: string,
): Effect.Effect<AssetWorkflowOutcome, AutomationError, R> {
  const context: AssetStepContext<R> = {
    runner,
    env,
    objectStore,
    payload,
    instanceId,
    eventKey: `outbox:${payload.event_id}`,
    logContext: {
      environment: env.ENVIRONMENT,
      job_id: payload.event_id,
      service: "automation",
      trace_id: correlationTraceId(payload),
      version: env.VERSION,
      workflow_id: instanceId,
    },
    leaseClaimed: { value: false },
  };
  const program = Effect.gen(function* () {
    const claim = yield* claimPhase(context);
    if (claim.kind === "skipped") return yield* completeOutcome(context, { outcome: "skipped" });
    if (claim.kind === "failed") return claim.outcome;
    const resolved = yield* resolvePhase(context, claim.asset);
    if (resolved.kind === "done") return resolved.outcome;
    return yield* producePhase(context, claim.asset, resolved.source, resolved.profile);
  });
  return program.pipe(
    Effect.catch((cause) => {
      if (!context.leaseClaimed.value) return Effect.fail(cause);
      logAssetWorkflowFailure(context, cause);
      return Effect.exit(
        tracedStep(context, assetWorkflowStepNames.finish, assetWorkflowStepConfig, () =>
          stepOutcome(
            finishAssetProcessingJob(env, context.eventKey, "failed", payload.asset_id, {
              error: safeErrorMessage(cause, "unknown asset workflow error"),
            }),
          ),
        ),
      ).pipe(Effect.flatMap(() => Effect.fail(cause)));
    }),
  );
}

const immediateStepRunner: AssetWorkflowStepRunner = {
  run: (_name, _config, step) => step(),
};

export function processAssetMediaMessage(
  env: AutomationEnv,
  objectStore: ObjectStore,
  message: OutboxMessage,
): Effect.Effect<"processed" | "skipped", AutomationJobError> {
  return runAssetProcessingSteps(
    immediateStepRunner,
    env,
    objectStore,
    assetWorkflowPayload(message),
    `asset-${message.event_id}`,
  ).pipe(
    Effect.map((result): "processed" | "skipped" =>
      result.outcome === "skipped" ? "skipped" : "processed",
    ),
    Effect.mapError(classifyJobError),
  );
}
