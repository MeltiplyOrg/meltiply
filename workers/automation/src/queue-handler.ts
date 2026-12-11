import {
  addNativeFollowsFromLink,
  elapsedMilliseconds,
  log,
  parseTraceparent,
  withNativeSpan,
} from "@meltiply/observability";
import type { ProviderService } from "@meltiply/providers";
import type { ReportingService } from "@meltiply/reporting";
import { Effect, Exit, Predicate } from "effect";

import type { AssetJobProcessor } from "./assets";
import { queueDiagnosticReport, registerDiagnostic } from "./diagnostic-reporting";
import {
  AssetWorkflowDispatcher,
  classifyJobError,
  configureJobLogging,
  exitToJobOutcome,
  jobScope,
  queueBackoffDelaySeconds,
  ReplyWorkflowDispatcher,
  runJobProgram,
  TerminalJobError,
  type AutomationJobError,
  type JobScope,
  type QueuePublisher,
} from "./effect/index";
import type { AutomationEnv } from "./env";
import {
  runDirectProgram,
  scheduleEagerOutboxRelay,
  withLazyModule,
  type AutomationDependencies,
  type WaitUntilExecutionContext,
} from "./handler-support";
import type { OutboxMessage, ProviderSyncMessage } from "./messages";
import {
  beginQueueFlow,
  parseQueueBody,
  queueCorrelation,
  queueEvent,
  queueJob,
  queueOrganizationId,
  queueProvider,
  queueTopic,
  type ParsedQueueBody,
} from "./queue-message-context";

interface QueueDispatchers {
  enqueueReplyWorkflow: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"enqueued", AutomationJobError, ReplyWorkflowDispatcher>;
  enqueueAssetWorkflow: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"enqueued", AutomationJobError, AssetWorkflowDispatcher>;
  processDistribution: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<
    "processed" | "skipped",
    AutomationJobError,
    ProviderService | QueuePublisher | ReportingService
  >;
  processProviderSync: (
    env: AutomationEnv,
    message: ProviderSyncMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError, ProviderService | QueuePublisher>;
  processChannelRevocation: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError>;
}

function buildQueueDispatchers(dependencies: AutomationDependencies): QueueDispatchers {
  const replyEnqueueOverride = dependencies.replyWorkflowEnqueue;
  const assetEnqueueOverride = dependencies.assetWorkflowEnqueue;
  return {
    processProviderSync: withLazyModule(
      dependencies.providerSyncProcessor,
      () => import("./provider-sync"),
      (module, env, message) => module.processProviderSyncMessage(env, message),
    ),
    enqueueReplyWorkflow: replyEnqueueOverride
      ? (env, message) => Effect.suspend(() => replyEnqueueOverride(env, message))
      : (_env, message) =>
          Effect.gen(function* () {
            const dispatcher = yield* ReplyWorkflowDispatcher;
            return yield* dispatcher.enqueue(message);
          }).pipe(Effect.mapError(classifyJobError)),
    enqueueAssetWorkflow: assetEnqueueOverride
      ? (env, message) => Effect.suspend(() => assetEnqueueOverride(env, message))
      : (_env, message) =>
          Effect.gen(function* () {
            const dispatcher = yield* AssetWorkflowDispatcher;
            return yield* dispatcher.enqueue(message);
          }).pipe(Effect.mapError(classifyJobError)),
    processDistribution: withLazyModule(
      dependencies.distributionProcessor,
      () => import("./distribution"),
      (module, env, message) =>
        module.processDistributionMessage(env, message, {
          providerRegistry: dependencies.providerRegistry,
        }),
    ),
    processChannelRevocation: withLazyModule(
      dependencies.channelRevocationProcessor,
      () => import("./channel-revocation"),
      (module, env, message) => module.processChannelRevocationMessage(env, message),
    ),
  };
}

function dispatchQueueMessage(
  env: AutomationEnv,
  parsed: ParsedQueueBody,
  dispatchers: QueueDispatchers,
  processorFor: () => Promise<AssetJobProcessor>,
): Effect.Effect<
  string,
  AutomationJobError,
  | ProviderService
  | ReplyWorkflowDispatcher
  | AssetWorkflowDispatcher
  | QueuePublisher
  | ReportingService
> {
  if (parsed.kind === "provider_sync") {
    return dispatchers.processProviderSync(env, parsed.message);
  }
  if (parsed.kind === "outbox") {
    const { message } = parsed;
    if (message.topic.startsWith("distribution.")) {
      return dispatchers.processDistribution(env, message);
    }
    if (message.topic === "channel.revocation.requested") {
      return dispatchers.processChannelRevocation(env, message);
    }
    if (message.topic === "comment.reply.requested") {
      return dispatchers.enqueueReplyWorkflow(env, message);
    }
    if (message.topic === "asset.processing.requested") {
      return dispatchers.enqueueAssetWorkflow(env, message);
    }
    if (message.topic === "notification.delivery.requested") {
      return Effect.flatMap(
        Effect.tryPromise({
          catch: (cause) => classifyJobError(cause),
          try: () => import("./notifications"),
        }),
        (module) => module.processNotificationMessage(env, message),
      );
    }
    return Effect.flatMap(
      Effect.tryPromise({
        catch: (cause) => classifyJobError(cause),
        try: () => processorFor(),
      }),
      (processor) => processor.process(message),
    );
  }
  return Effect.fail(
    new TerminalJobError({
      code: "unknown_message_type",
      message: "unsupported queue message reached the dispatcher",
    }),
  );
}

type QueueOutcomeContext = {
  readonly env: AutomationEnv;
  readonly event: string;
  readonly executionCtx: WaitUntilExecutionContext;
  readonly flow: Awaited<ReturnType<typeof beginQueueFlow>>;
  readonly job: string;
  readonly latencyMs: number;
  readonly message: Message<unknown>;
  readonly parsed: ParsedQueueBody;
  readonly provider: string | undefined;
  readonly queue: string;
  readonly scope: JobScope;
};

type JobOutcomeResult = ReturnType<typeof exitToJobOutcome>;

async function settleNonProcessedOutcome(
  ctx: QueueOutcomeContext,
  outcome: "rejected" | "ambiguous" | "retry",
  result: JobOutcomeResult,
) {
  const isRetry = outcome === "retry";
  const flowStatus = outcome === "ambiguous" ? "succeeded" : "failed";
  const level = isRetry ? "error" : "warn";
  const retryClass =
    outcome === "rejected" ? "none" : outcome === "ambiguous" ? "reconciliation" : "queue_backoff";
  if (isRetry) {
    await ctx.flow?.finish(flowStatus);
    ctx.message.retry({ delaySeconds: queueBackoffDelaySeconds(ctx.message.attempts) });
  } else {
    ctx.message.ack();
    await ctx.flow?.finish(flowStatus);
  }
  log(level, ctx.scope.logContext, {
    attempts: ctx.message.attempts,
    ...(result.diagnostic ?? (isRetry ? { error_code: "queue_job_failed" } : {})),
    event: ctx.event,
    job: ctx.job,
    latency_ms: ctx.latencyMs,
    message_id: ctx.message.id,
    outcome,
    ...(ctx.provider ? { provider: ctx.provider } : {}),
    queue: ctx.queue,
    retry_class: retryClass,
  });
  const topic = queueTopic(ctx.parsed);
  registerDiagnostic(
    ctx.executionCtx,
    ctx.env,
    queueDiagnosticReport(result.failure, {
      outcome,
      ...(ctx.provider ? { provider: ctx.provider } : {}),
      ...(topic ? { topic } : {}),
    }),
    ctx.scope.logContext,
  );
}

async function settleQueueOutcome(
  ctx: QueueOutcomeContext,
  exit: Exit.Exit<string, AutomationJobError>,
): Promise<boolean> {
  const result = exitToJobOutcome(exit);
  if (result.outcome !== "processed") {
    await settleNonProcessedOutcome(ctx, result.outcome, result);
    return false;
  }
  ctx.message.ack();
  await ctx.flow?.finish("succeeded");
  const processorOutcome =
    Exit.isSuccess(exit) && Predicate.isString(exit.value) ? exit.value : "processed";
  log("info", ctx.scope.logContext, {
    attempts: ctx.message.attempts,
    event: ctx.event,
    job: ctx.job,
    latency_ms: ctx.latencyMs,
    message_id: ctx.message.id,
    outcome: processorOutcome,
    ...(ctx.provider ? { provider: ctx.provider } : {}),
    queue: ctx.queue,
    retry_class: "none",
    ...(ctx.parsed.kind === "provider_sync" ? { workload: ctx.parsed.message.workload } : {}),
  });
  return ctx.parsed.kind === "outbox" && ctx.parsed.message.topic.startsWith("distribution.");
}

interface BatchConsumeContext {
  readonly dependencies: AutomationDependencies;
  readonly dispatchers: QueueDispatchers;
  readonly env: AutomationEnv;
  readonly executionCtx: WaitUntilExecutionContext;
  readonly provider: string | undefined;
  readonly queue: string;
  readonly resolveAssetProcessor: () => Promise<AssetJobProcessor>;
}

async function consumeQueueMessage(
  batchCtx: BatchConsumeContext,
  message: Message<unknown>,
): Promise<boolean> {
  const startedAt = performance.now();
  const parsed = parseQueueBody(message);
  const correlation = queueCorrelation(parsed, message.id);
  const event = queueEvent(parsed);
  const job = queueJob(parsed);
  const rawTraceparent = parsed.kind === "outbox" ? parsed.message.traceparent : undefined;
  const propagatedTraceparent = parseTraceparent(rawTraceparent) ? rawTraceparent : null;
  const scope = jobScope(
    batchCtx.env,
    {
      jobId: correlation.jobId,
      queue: batchCtx.queue,
      ...(correlation.requestId ? { requestId: correlation.requestId } : {}),
      source: "queue",
      traceId: correlation.traceId,
      ...(propagatedTraceparent ? { traceparent: propagatedTraceparent } : {}),
    },
    {
      ...(batchCtx.dependencies.providerRegistry
        ? { providerRegistry: batchCtx.dependencies.providerRegistry }
        : {}),
      ...(batchCtx.dependencies.queuePublisherLayer
        ? { queuePublisherLayer: batchCtx.dependencies.queuePublisherLayer(batchCtx.env) }
        : {}),
    },
  );
  const flow = await beginQueueFlow(batchCtx.env, {
    correlation,
    event,
    job,
    organizationId: queueOrganizationId(parsed),
    provider: batchCtx.provider,
    queue: batchCtx.queue,
  });
  const program = dispatchQueueMessage(
    batchCtx.env,
    parsed,
    batchCtx.dispatchers,
    batchCtx.resolveAssetProcessor,
  );
  const exit = await withNativeSpan(
    `queue.process ${job}`,
    {
      "messaging.destination.name": batchCtx.queue,
      "messaging.message.id": message.id,
      "messaging.operation": "process",
      "messaging.system": "cloudflare_queues",
    },
    (span) => {
      addNativeFollowsFromLink(span, rawTraceparent);
      return runJobProgram(program, scope.runtimeLayer);
    },
  );
  return settleQueueOutcome(
    {
      env: batchCtx.env,
      event,
      executionCtx: batchCtx.executionCtx,
      flow,
      job,
      latencyMs: elapsedMilliseconds(startedAt),
      message,
      parsed,
      provider: batchCtx.provider,
      queue: batchCtx.queue,
      scope,
    },
    exit,
  );
}

export function createQueueHandler(
  dependencies: AutomationDependencies,
  processorFor: (env: AutomationEnv) => AssetJobProcessor | Promise<AssetJobProcessor>,
) {
  const dispatchers = buildQueueDispatchers(dependencies);
  return async (
    batch: MessageBatch<unknown>,
    bindings: AutomationEnv,
    executionCtx: WaitUntilExecutionContext,
  ) => {
    const env = { ...bindings };
    configureJobLogging(env);
    let assetProcessor: Promise<AssetJobProcessor> | undefined;
    const provider = queueProvider(batch.queue);
    if (
      env.PUBLISH_BATCH_CONCURRENCY !== undefined &&
      env.PUBLISH_BATCH_CONCURRENCY !== "1" &&
      env.PUBLISH_BATCH_CONCURRENCY !== "2"
    ) {
      throw new RangeError("PUBLISH_BATCH_CONCURRENCY must be 1 or 2");
    }
    const batchCtx: BatchConsumeContext = {
      dependencies,
      dispatchers,
      env,
      executionCtx,
      provider,
      queue: batch.queue,
      resolveAssetProcessor: () => (assetProcessor ??= Promise.resolve(processorFor(env))),
    };
    let eagerRelayPending = false;
    const consume = async (message: Message<unknown>) => {
      if (await consumeQueueMessage(batchCtx, message)) eagerRelayPending = true;
    };
    if (provider && env.PUBLISH_BATCH_CONCURRENCY === "2") {
      const { consumePublishPartitions, partitionPublishBatch } = await import("./publish-batch");
      const partitions = await runDirectProgram(env, partitionPublishBatch(env, batch.messages));
      await consumePublishPartitions(partitions, consume);
    } else {
      for (const message of batch.messages) await consume(message);
    }
    if (eagerRelayPending) {
      scheduleEagerOutboxRelay(
        executionCtx,
        env,
        dependencies.relay,
        dependencies.queuePublisherLayer,
      );
    }
  };
}
