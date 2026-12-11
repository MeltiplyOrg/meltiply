import { createTraceId, elapsedMilliseconds, errorDiagnostic, log } from "@meltiply/observability";
import { Effect, Exit, type Layer } from "effect";
import type { ProviderRegistry } from "@meltiply/providers";
import type { DeliverySummary, ReportingService } from "@meltiply/reporting";

import type { AssetJobProcessor } from "./assets";
import {
  classifyJobError,
  jobScope,
  recoverJobErrorCause,
  runJobProgram,
  type AssetWorkflowDispatcher,
  type AutomationJobError,
  type PublishQueueResolver,
  type QueuePublisher,
  type ReplyWorkflowDispatcher,
} from "./effect/index";
import type { AutomationEnv } from "./env";
import type { OutboxMessage, ProviderSyncMessage } from "./messages";
import type { OutboxRelayResult } from "./outbox";
import type { ProviderDueResult } from "./provider-sync";
import type { RetentionResult } from "./retention";
import type { UsageReportResult } from "./usage-reporting";

export type WaitUntilExecutionContext = {
  readonly waitUntil: (promise: Promise<unknown>) => void;
};

export interface AutomationDependencies {
  providerRegistry?: ProviderRegistry;
  queuePublisherLayer?: (env: AutomationEnv) => Layer.Layer<QueuePublisher>;
  assetProcessorFor?: (env: AutomationEnv) => AssetJobProcessor | Promise<AssetJobProcessor>;
  sweepAccountAnalytics?: (
    env: AutomationEnv,
  ) => Effect.Effect<{ failed: number; recorded: number; scanned: number }, AutomationJobError>;
  relay?: (env: AutomationEnv) => Effect.Effect<OutboxRelayResult, AutomationJobError>;
  enqueueDue?: (env: AutomationEnv) => Effect.Effect<number, AutomationJobError>;
  sweepDue?: (env: AutomationEnv) => Effect.Effect<number, AutomationJobError>;
  sweepProviderDue?: (env: AutomationEnv) => Effect.Effect<ProviderDueResult, AutomationJobError>;
  enqueueDueReplyReconciliations?: (
    env: AutomationEnv,
  ) => Effect.Effect<number, AutomationJobError>;
  runRetention?: (env: AutomationEnv) => Effect.Effect<RetentionResult, AutomationJobError>;
  deliverImprovementReports?: Effect.Effect<DeliverySummary, AutomationJobError, ReportingService>;
  enqueueDailyUsageReport?: (
    env: AutomationEnv,
  ) => Effect.Effect<UsageReportResult, AutomationJobError, ReportingService>;
  providerSyncProcessor?: (
    env: AutomationEnv,
    message: ProviderSyncMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError>;
  replyWorkflowEnqueue?: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"enqueued", AutomationJobError>;
  assetWorkflowEnqueue?: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"enqueued", AutomationJobError>;
  channelRevocationProcessor?: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError>;
  distributionProcessor?: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError>;
}

const EAGER_RELAY_BATCH_SIZE = 50;

export function withLazyModule<M, Args extends unknown[], A, R = never>(
  override: ((...args: Args) => Effect.Effect<A, AutomationJobError, R>) | undefined,
  load: () => Promise<M>,
  invoke: (module: M, ...args: Args) => Effect.Effect<A, AutomationJobError, R>,
): (...args: Args) => Effect.Effect<A, AutomationJobError, R> {
  if (override) {
    return (...args) => Effect.suspend(() => override(...args));
  }
  return (...args) =>
    Effect.flatMap(Effect.tryPromise({ catch: classifyJobError, try: load }), (module) =>
      invoke(module, ...args),
    );
}

export function runOutboxRelayProgram(
  env: AutomationEnv,
  relay?: (env: AutomationEnv) => Effect.Effect<OutboxRelayResult, AutomationJobError>,
): Effect.Effect<OutboxRelayResult, AutomationJobError, QueuePublisher | PublishQueueResolver> {
  return withLazyModule(
    relay,
    () => import("./outbox"),
    (module, targetEnv) => module.relayOutbox(targetEnv, EAGER_RELAY_BATCH_SIZE),
  )(env);
}

export async function runDirectProgram<A, E>(
  env: AutomationEnv,
  program: Effect.Effect<
    A,
    E,
    QueuePublisher | PublishQueueResolver | ReplyWorkflowDispatcher | AssetWorkflowDispatcher
  >,
  queuePublisherLayer?: (env: AutomationEnv) => Layer.Layer<QueuePublisher>,
): Promise<A> {
  const scope = jobScope(
    env,
    {
      jobId: crypto.randomUUID(),
      source: "direct",
      traceId: createTraceId(),
    },
    {
      ...(queuePublisherLayer ? { queuePublisherLayer: queuePublisherLayer(env) } : {}),
    },
  );
  const exit = await runJobProgram(program, scope.runtimeLayer);
  if (Exit.isSuccess(exit)) return exit.value;
  throw recoverJobErrorCause(exit.cause);
}

export function scheduleEagerOutboxRelay(
  executionCtx: WaitUntilExecutionContext | undefined,
  env: AutomationEnv,
  relay?: (env: AutomationEnv) => Effect.Effect<OutboxRelayResult, AutomationJobError>,
  queuePublisherLayer?: (env: AutomationEnv) => Layer.Layer<QueuePublisher>,
): void {
  const startedAt = performance.now();
  const logContext = {
    environment: env.ENVIRONMENT,
    service: "automation",
    trace_id: createTraceId(),
    version: env.VERSION,
  } as const;
  const task = runDirectProgram(env, runOutboxRelayProgram(env, relay), queuePublisherLayer).then(
    (result) => {
      if (result.claimed === 0 && result.failed === 0 && result.dead === 0) return;
      log(result.failed > 0 || result.dead > 0 ? "warn" : "info", logContext, {
        event: "outbox_eager_relay",
        latency_ms: elapsedMilliseconds(startedAt),
        outcome: "ok",
        relayed_claimed: result.claimed,
        relayed_dead: result.dead,
        relayed_failed: result.failed,
        relayed_published: result.published,
        retry_class: result.failed > 0 ? "platform_retry" : "none",
      });
    },
    (cause: unknown) => {
      log("error", logContext, {
        ...errorDiagnostic(cause),
        error_code: "outbox_eager_relay_failed",
        event: "outbox_eager_relay",
        latency_ms: elapsedMilliseconds(startedAt),
        outcome: "failed",
        retry_class: "platform_retry",
      });
    },
  );
  try {
    executionCtx?.waitUntil(task);
  } catch {
    void task;
  }
}
