import {
  tracing,
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { PLATFORM_IDS } from "@meltiply/domain";
import {
  createTraceId,
  errorDiagnostic,
  elapsedMilliseconds,
  log,
  parseTraceparent,
  registerNativeTracing,
  parseTraceparentContext,
  withNativeSpan,
  type NativeSpan,
} from "@meltiply/observability";

import { Cause, Effect, Exit, Predicate } from "effect";
import type { ProviderRegistry, ProviderService } from "@meltiply/providers";
import {
  classifyJobError,
  configureJobLogging,
  exitToJobOutcome,
  jobScope,
  queueBackoffDelaySeconds,
  recoverJobErrorCause,
  ReplyWorkflowDispatcher,
  runJobProgram,
  TerminalJobError,
  type AutomationJobError,
  type JobScope,
  type PublishQueueResolver,
  type QueuePublisher,
} from "./effect/index";
import type { DeliverySummary, ReportingService } from "@meltiply/reporting";
import type { AssetJobProcessor } from "./assets";
import type { AutomationEnv } from "./env";
import { toError } from "./errors";
import {
  isOutboxMessage,
  isProviderSyncMessage,
  isReplyWorkflowPayload,
  replyWorkflowMessage,
  type OutboxMessage,
  type ReplyWorkflowPayload,
  type ProviderSyncMessage,
} from "./messages";
import { flowDatabaseAvailable, flowExplorerEnabled, flowRecorderFor } from "./flow-observability";

registerNativeTracing(tracing);
import {
  queueDiagnosticReport,
  registerDiagnostic,
  scheduledDiagnosticReport,
} from "./diagnostic-reporting";
import type { OutboxRelayResult } from "./outbox";
import type { ProviderDueResult } from "./provider-sync";
import type { RetentionResult } from "./retention";
import { logReplyWorkflowStep } from "./trace";
import type { UsageReportResult } from "./usage-reporting";

const publishQueuePattern = new RegExp(`publish-(${PLATFORM_IDS.join("|")})(?:-|$)`);

const EAGER_RELAY_BATCH_SIZE = 50;

function runOutboxRelayProgram(
  env: AutomationEnv,
  relay?: (env: AutomationEnv) => Effect.Effect<OutboxRelayResult, AutomationJobError>,
): Effect.Effect<OutboxRelayResult, AutomationJobError, QueuePublisher | PublishQueueResolver> {
  return withLazyModule(
    relay,
    () => import("./outbox"),
    (module, targetEnv) => module.relayOutbox(targetEnv, EAGER_RELAY_BATCH_SIZE),
  )(env);
}

function scheduleEagerOutboxRelay(
  executionCtx: ExecutionContext | undefined,
  env: AutomationEnv,
  relay?: (env: AutomationEnv) => Effect.Effect<OutboxRelayResult, AutomationJobError>,
): void {
  const startedAt = performance.now();
  const logContext = {
    environment: env.ENVIRONMENT,
    service: "automation",
    trace_id: createTraceId(),
    version: env.VERSION,
  } as const;
  const task = runDirectProgram(env, runOutboxRelayProgram(env, relay)).then(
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

function replyWorkflowFailure(exit: Exit.Exit<unknown, unknown>): Error {
  return Exit.isSuccess(exit)
    ? new Error("reply workflow step failed")
    : toError(Cause.squash(exit.cause));
}

function addFollowsFromLink(
  span: Pick<NativeSpan, "addLink">,
  traceparent: string | null | undefined,
): void {
  const upstream = parseTraceparentContext(traceparent);
  if (!upstream) return;
  span.addLink({
    attributes: { "link.type": "follows-from" },
    context: upstream,
  });
}

async function runNativeReplyWorkflowProgram(
  event: Readonly<WorkflowEvent<ReplyWorkflowPayload>>,
  program: Effect.Effect<string, AutomationJobError, ProviderService>,
  scope: JobScope,
) {
  return withNativeSpan(
    "reply.workflow",
    {
      "meltiply.outbox.event_id": event.payload.event_id,
      "meltiply.workflow": "reply",
      "meltiply.workflow.instance_id": event.instanceId,
    },
    (span) => {
      addFollowsFromLink(span, event.payload.traceparent);
      return runJobProgram(program, scope.runtimeLayer);
    },
  );
}

function replyWorkflowStepResult(
  env: AutomationEnv,
  executionCtx: ExecutionContext | undefined,
  scope: JobScope,
  startedAt: number,
  exit: Exit.Exit<unknown, unknown>,
) {
  const mapped = exitToJobOutcome(exit);
  const latencyMs = elapsedMilliseconds(startedAt);
  if (mapped.outcome === "processed") {
    const outcome =
      Exit.isSuccess(exit) && typeof exit.value === "string" ? exit.value : "processed";
    logReplyWorkflowStep("info", scope.logContext, { latencyMs, outcome, retryClass: "none" });
    scheduleEagerOutboxRelay(executionCtx, env);
    return { outcome };
  }
  if (mapped.outcome === "ambiguous") {
    logReplyWorkflowStep("warn", scope.logContext, {
      diagnostic: mapped.diagnostic,
      errorCode: "reply_workflow_step_ambiguous",
      latencyMs,
      outcome: "ambiguous",
      retryClass: "reconciliation",
    });
    return { outcome: "ambiguous" };
  }
  const cause = replyWorkflowFailure(exit);
  if (mapped.outcome === "rejected") {
    logReplyWorkflowStep("warn", scope.logContext, {
      diagnostic: mapped.diagnostic,
      errorCode: "reply_workflow_step_rejected",
      latencyMs,
      outcome: "rejected",
      retryClass: "none",
    });
    return { outcome: "rejected" };
  }
  registerDiagnostic(
    executionCtx,
    env,
    queueDiagnosticReport(cause, { outcome: "retry", topic: "comment.reply.requested" }),
    scope.logContext,
  );
  logReplyWorkflowStep("error", scope.logContext, {
    diagnostic: errorDiagnostic(cause),
    errorCode: "reply_workflow_step_failed",
    latencyMs,
    outcome: "retry",
    retryClass: "workflow_backoff",
  });
  throw cause;
}

async function runReplyWorkflowStep(
  event: Readonly<WorkflowEvent<ReplyWorkflowPayload>>,
  env: AutomationEnv,
  executionCtx: ExecutionContext | undefined,
) {
  const startedAt = performance.now();
  const workflowMessage = replyWorkflowMessage(event.payload);
  const scope = jobScope(env, {
    jobId: event.payload.event_id,
    ...(event.payload.request_id ? { requestId: event.payload.request_id } : {}),
    source: "workflow",
    traceId: correlationTraceId(event.payload),
    ...(event.payload.traceparent ? { traceparent: event.payload.traceparent } : {}),
    workflowId: event.instanceId,
  });
  const program = Effect.flatMap(
    Effect.tryPromise({
      catch: (cause) => classifyJobError(cause),
      try: () => import("./replies"),
    }),
    (module) => module.processReplyMessage(env, workflowMessage),
  );
  const exit = await runNativeReplyWorkflowProgram(event, program, scope);
  return replyWorkflowStepResult(env, executionCtx, scope, startedAt, exit);
}

export class ReplyWorkflow extends WorkflowEntrypoint<AutomationEnv, ReplyWorkflowPayload> {
  async run(event: Readonly<WorkflowEvent<ReplyWorkflowPayload>>, step: WorkflowStep) {
    configureJobLogging(this.env);
    if (!isReplyWorkflowPayload(event.payload)) {
      throw new TypeError("ReplyWorkflow accepts only reply.workflow payloads");
    }
    return step.do(
      "deliver or reconcile provider reply",
      { retries: { backoff: "exponential", delay: "15 seconds", limit: 10 }, timeout: "5 minutes" },
      async () => runReplyWorkflowStep(event, { ...this.env }, this.ctx),
    );
  }
}

export { MediaProcessorContainer } from "./native-processor-container";

export interface AutomationDependencies {
  providerRegistry?: ProviderRegistry;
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
  channelRevocationProcessor?: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError>;
  distributionProcessor?: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"processed" | "skipped", AutomationJobError>;
}

type ScheduledTier = "daily" | "hourly";

const SCHEDULED_TIERS: Readonly<Record<ScheduledTier, string>> = {
  daily: "0 0 * * *",
  hourly: "0 * * * *",
};

type ScheduledWorkName =
  | "account-analytics-sweep"
  | "asset-maintenance"
  | "distribution-sweep"
  | "due-distribution-scan"
  | "outbox-relay"
  | "provider-sync-sweep"
  | "reply-reconciliation"
  | "improvement-reporting-delivery"
  | "usage-reporting"
  | "retention";

interface ScheduledWorkUnit {
  empty: unknown;
  field: string;
  name: ScheduledWorkName;
  run: (
    env: AutomationEnv,
  ) => Effect.Effect<
    unknown,
    AutomationJobError,
    ProviderService | QueuePublisher | PublishQueueResolver | ReportingService
  >;
  tier: ScheduledTier;
}

function withLazyModule<M, Args extends unknown[], A, R = never>(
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

function correlationTraceId(payload: ReplyWorkflowPayload): string {
  return (
    parseTraceparent(payload.traceparent)?.traceId ??
    createTraceId(undefined, payload.request_id ?? payload.event_id)
  );
}

function queueCorrelation(body: unknown, messageId: string) {
  const jobId = isProviderSyncMessage(body) || isOutboxMessage(body) ? body.event_id : messageId;
  const requestId = isProviderSyncMessage(body)
    ? body.event_id
    : isOutboxMessage(body)
      ? (body.request_id ?? undefined)
      : undefined;
  const traceparent = isOutboxMessage(body) ? parseTraceparent(body.traceparent) : null;
  return {
    jobId,
    requestId,
    traceId: traceparent?.traceId ?? createTraceId(undefined, requestId ?? jobId),
  };
}

function queueEvent(body: unknown): string {
  if (isProviderSyncMessage(body)) return "provider_sync_job";
  if (isOutboxMessage(body)) {
    if (body.topic.startsWith("distribution.")) {
      return "distribution_job";
    }
    if (body.topic === "channel.revocation.requested") {
      return "channel_revocation_job";
    }
    if (body.topic === "comment.reply.requested") {
      return "reply_job";
    }
    if (body.topic === "notification.delivery.requested") {
      return "notification_job";
    }
    return "asset_job";
  }
  return "unsupported_queue_message";
}

function queueJob(body: unknown): string {
  if (isProviderSyncMessage(body)) return body.workload;
  if (isOutboxMessage(body)) return body.topic;
  return "unsupported";
}

function queueProvider(queue: string): string | undefined {
  return publishQueuePattern.exec(queue)?.[1];
}

function hasStringOrganizationId(body: object): body is { organization_id: string } {
  return "organization_id" in body && typeof body.organization_id === "string";
}

function isOutboxRelayResult(value: unknown): value is OutboxRelayResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "claimed" in value &&
    typeof value.claimed === "number" &&
    "dead" in value &&
    typeof value.dead === "number" &&
    "failed" in value &&
    typeof value.failed === "number" &&
    "published" in value &&
    typeof value.published === "number"
  );
}

function isRetentionResult(value: unknown): value is RetentionResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "deleted" in value &&
    typeof value.deleted === "number" &&
    "errors" in value &&
    typeof value.errors === "number"
  );
}

async function beginQueueFlow(
  env: AutomationEnv,
  input: {
    correlation: { jobId?: string; requestId?: string; traceId: string };
    event: string;
    job: string;
    organizationId?: string;
    provider?: string;
    queue: string;
  },
) {
  if (!flowExplorerEnabled(env) || !flowDatabaseAvailable(env) || !input.correlation.requestId) {
    return null;
  }
  const recorder = flowRecorderFor(env);
  const runId = await recorder.startRunForRequest({
    entrypoint: `queue:${input.event}`,
    orgId: input.organizationId,
    requestId: input.correlation.requestId,
    traceId: input.correlation.traceId,
  });
  if (!runId) return null;
  const stepIds: string[] = [];
  const consumeStepId = await recorder.recordStep({
    nodeKey: "queue",
    operation: "consume_message",
    orgId: input.organizationId,
    jobId: input.correlation.jobId,
    metadata: { event: input.event, job: input.job },
    provider: input.provider,
    queueName: input.queue,
    requestId: input.correlation.requestId,
    runId,
    service: "automation",
    traceId: input.correlation.traceId,
  });
  if (consumeStepId) stepIds.push(consumeStepId);
  const processNode = input.event === "reply_job" ? "workflow" : "automation";
  const processStepId = await recorder.recordStep({
    nodeKey: processNode,
    operation: input.event === "reply_job" ? "enqueue_reply_workflow" : `process:${input.job}`,
    orgId: input.organizationId,
    jobId: input.correlation.jobId,
    metadata: { event: input.event },
    provider: input.provider,
    queueName: input.queue,
    requestId: input.correlation.requestId,
    runId,
    service: "automation",
    traceId: input.correlation.traceId,
  });
  if (processStepId) stepIds.push(processStepId);
  return {
    async finish(outcome: "failed" | "succeeded") {
      const stepOutcome =
        outcome === "succeeded"
          ? { status: "succeeded" as const }
          : {
              errorCode: "queue_job_failed",
              retryable: true,
              status: "failed" as const,
            };
      for (const stepId of stepIds) {
        await recorder.finishStep(stepId, stepOutcome);
      }
      await recorder.finishRun(runId, stepOutcome);
    },
  };
}

interface QueueDispatchInput {
  body: unknown;
  enqueueReplyWorkflow: (
    env: AutomationEnv,
    message: OutboxMessage,
  ) => Effect.Effect<"enqueued", AutomationJobError, ReplyWorkflowDispatcher>;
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
  processorFor: () => Promise<AssetJobProcessor>;
}

function dispatchQueueMessage(
  env: AutomationEnv,
  input: QueueDispatchInput,
): Effect.Effect<
  string,
  AutomationJobError,
  ProviderService | ReplyWorkflowDispatcher | QueuePublisher | ReportingService
> {
  const { body } = input;
  if (isProviderSyncMessage(body)) {
    return input.processProviderSync(env, body);
  }
  if (isOutboxMessage(body) && body.topic.startsWith("distribution.")) {
    return input.processDistribution(env, body);
  }
  if (isOutboxMessage(body) && body.topic === "channel.revocation.requested") {
    return input.processChannelRevocation(env, body);
  }
  if (isOutboxMessage(body) && body.topic === "comment.reply.requested") {
    return input.enqueueReplyWorkflow(env, body);
  }
  if (isOutboxMessage(body) && body.topic === "notification.delivery.requested") {
    return Effect.flatMap(
      Effect.tryPromise({
        catch: (cause) => classifyJobError(cause),
        try: () => import("./notifications"),
      }),
      (module) => module.processNotificationMessage(env, body),
    );
  }
  if (isOutboxMessage(body)) {
    return Effect.flatMap(
      Effect.tryPromise({
        catch: (cause) => classifyJobError(cause),
        try: () => input.processorFor(),
      }),
      (processor) => processor.process(body),
    );
  }
  return Effect.fail(
    new TerminalJobError({
      code: "unknown_message_type",
      message: "unsupported queue message reached the dispatcher",
    }),
  );
}

export interface AutomationHandler extends ExportedHandler<AutomationEnv, unknown> {
  fetch: (
    request: Request,
    env: AutomationEnv,
    ctx: ExecutionContext,
  ) => Response | Promise<Response>;
  queue: NonNullable<ExportedHandler<AutomationEnv, unknown>["queue"]>;
  scheduled: (
    controller: ScheduledController | null | undefined,
    env: AutomationEnv,
    ctx: ExecutionContext,
  ) => void | Promise<void>;
}

export function createAutomationHandler(
  dependencies: AutomationDependencies = {},
): AutomationHandler {
  const processorFor =
    dependencies.assetProcessorFor ??
    (async (env) => (await import("./assets")).createAssetJobProcessor(env));
  const scheduledWork: readonly ScheduledWorkUnit[] = [
    {
      empty: 0,
      field: "due_distributions",
      name: "due-distribution-scan",
      run: withLazyModule(
        dependencies.enqueueDue,
        () => import("./distribution"),
        (module, env) => module.enqueueDueDistributions(env),
      ),
      tier: "hourly",
    },
    {
      empty: { claimed: 0, dead: 0, failed: 0, published: 0 },
      field: "outbox",
      name: "outbox-relay",
      run: withLazyModule(
        dependencies.relay,
        () => import("./outbox"),
        (module, env) => module.relayOutbox(env),
      ),
      tier: "hourly",
    },
    {
      empty: undefined,
      field: "maintenance",
      name: "asset-maintenance",
      run: (env) =>
        Effect.flatMap(
          Effect.tryPromise({
            catch: classifyJobError,
            try: () => Promise.resolve(processorFor(env)),
          }),
          (processor) => processor.runMaintenance,
        ),
      tier: "hourly",
    },
    {
      empty: 0,
      field: "distribution_sweep",
      name: "distribution-sweep",
      run: withLazyModule(
        dependencies.sweepDue,
        () => import("./distribution"),
        (module, env) => module.sweepDueDistributions(env),
      ),
      tier: "hourly",
    },
    {
      empty: { analytics: 0, comments: 0, token_refresh: 0 },
      field: "provider_sync_sweep",
      name: "provider-sync-sweep",
      run: withLazyModule(
        dependencies.sweepProviderDue,
        () => import("./provider-sync"),
        (module, env) => module.sweepDueProviderJobs(env),
      ),
      tier: "hourly",
    },
    {
      empty: undefined,
      field: "reply_reconciliations",
      name: "reply-reconciliation",
      run: withLazyModule(
        dependencies.enqueueDueReplyReconciliations,
        () => import("./reply-reconciliation"),
        (module, env) => module.enqueueDueReplyReconciliations(env),
      ),
      tier: "hourly",
    },
    {
      empty: { failed: 0, recorded: 0, scanned: 0 },
      field: "account_analytics",
      name: "account-analytics-sweep",
      run: withLazyModule(
        dependencies.sweepAccountAnalytics,
        () => import("./account-analytics"),
        (module, env) => module.sweepAccountAnalytics(env),
      ),
      tier: "hourly",
    },
    {
      empty: undefined,
      field: "retention",
      name: "retention",
      run: withLazyModule(
        dependencies.runRetention,
        () => import("./retention"),
        (module, env) => module.runRetention(env),
      ),
      tier: "daily",
    },
    {
      empty: { considered: 0, queued: 0 },
      field: "usage",
      name: "usage-reporting",
      run: withLazyModule(
        dependencies.enqueueDailyUsageReport,
        () => import("./usage-reporting"),
        (module, env) => module.enqueueDailyUsageReport(env),
      ),
      tier: "daily",
    },
    {
      empty: { claimed: 0, delivered: 0, discarded: 0, failed: 0, released: 0, skipped: 0 },
      field: "reporting",
      name: "improvement-reporting-delivery",
      run: (_env) =>
        dependencies.deliverImprovementReports ??
        Effect.flatMap(
          Effect.tryPromise({
            catch: (cause) => classifyJobError(cause),
            try: () => import("./reporting"),
          }),
          (module) => module.deliverImprovementReports,
        ),
      tier: "daily",
    },
  ];
  const processProviderSync: QueueDispatchInput["processProviderSync"] = withLazyModule(
    dependencies.providerSyncProcessor,
    () => import("./provider-sync"),
    (module, env, message) => module.processProviderSyncMessage(env, message),
  );
  const replyEnqueueOverride = dependencies.replyWorkflowEnqueue;
  const enqueueReplyWorkflow: QueueDispatchInput["enqueueReplyWorkflow"] = replyEnqueueOverride
    ? (env, message) => Effect.suspend(() => replyEnqueueOverride(env, message))
    : (_env, message) =>
        Effect.gen(function* () {
          const dispatcher = yield* ReplyWorkflowDispatcher;
          return yield* dispatcher.enqueue(message);
        }).pipe(Effect.mapError(classifyJobError));
  const processDistribution: QueueDispatchInput["processDistribution"] = withLazyModule(
    dependencies.distributionProcessor,
    () => import("./distribution"),
    (module, env, message) =>
      module.processDistributionMessage(env, message, {
        providerRegistry: dependencies.providerRegistry,
      }),
  );
  const processChannelRevocation: QueueDispatchInput["processChannelRevocation"] = withLazyModule(
    dependencies.channelRevocationProcessor,
    () => import("./channel-revocation"),
    (module, env, message) => module.processChannelRevocationMessage(env, message),
  );

  return {
    fetch(_request, env) {
      configureJobLogging(env);
      return Response.json({
        environment: env.ENVIRONMENT,
        service: "automation",
        status: "ok",
        version: env.VERSION,
      });
    },

    async queue(batch, bindings, executionCtx) {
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
      const relayOutbox = dependencies.relay;
      let eagerRelayPending = false;
      const consume = async (message: Message<unknown>) => {
        const startedAt = performance.now();
        const correlation = queueCorrelation(message.body, message.id);
        const event = queueEvent(message.body);
        const job = queueJob(message.body);
        const body = message.body;
        const propagatedTraceparent =
          isOutboxMessage(body) && parseTraceparent(body.traceparent) ? body.traceparent : null;
        const scope: JobScope = jobScope(
          env,
          {
            jobId: correlation.jobId,
            queue: batch.queue,
            ...(correlation.requestId ? { requestId: correlation.requestId } : {}),
            source: "queue",
            traceId: correlation.traceId,
            ...(propagatedTraceparent ? { traceparent: propagatedTraceparent } : {}),
          },
          {
            ...(dependencies.providerRegistry
              ? { providerRegistry: dependencies.providerRegistry }
              : {}),
          },
        );
        const organizationId =
          Predicate.isObject(body) && hasStringOrganizationId(body)
            ? body.organization_id
            : undefined;
        const flow = await beginQueueFlow(env, {
          correlation,
          event,
          job,
          organizationId,
          provider,
          queue: batch.queue,
        });
        const program = dispatchQueueMessage(env, {
          body,
          enqueueReplyWorkflow,
          processDistribution,
          processChannelRevocation,
          processProviderSync,
          processorFor: () => (assetProcessor ??= Promise.resolve(processorFor(env))),
        });
        const exit = await withNativeSpan(
          `queue.process ${job}`,
          {
            "messaging.destination.name": batch.queue,
            "messaging.message.id": message.id,
            "messaging.operation": "process",
            "messaging.system": "cloudflare_queues",
          },
          (span) => {
            addFollowsFromLink(span, isOutboxMessage(body) ? body.traceparent : undefined);
            return runJobProgram(program, scope.runtimeLayer);
          },
        );
        const { diagnostic, failure, outcome } = exitToJobOutcome(exit);
        const latencyMs = elapsedMilliseconds(startedAt);
        if (outcome === "processed") {
          message.ack();
          await flow?.finish("succeeded");
          if (isOutboxMessage(body) && body.topic.startsWith("distribution.")) {
            eagerRelayPending = true;
          }
          const processorOutcome =
            Exit.isSuccess(exit) && typeof exit.value === "string" ? exit.value : "processed";
          log("info", scope.logContext, {
            attempts: message.attempts,
            event,
            job,
            latency_ms: latencyMs,
            message_id: message.id,
            outcome: processorOutcome,
            ...(provider ? { provider } : {}),
            queue: batch.queue,
            retry_class: "none",
            ...(isProviderSyncMessage(body) ? { workload: body.workload } : {}),
          });
          return;
        }
        if (outcome === "rejected") {
          message.ack();
          await flow?.finish("failed");
          log("warn", scope.logContext, {
            attempts: message.attempts,
            ...(diagnostic ?? {}),
            event,
            job,
            latency_ms: latencyMs,
            message_id: message.id,
            outcome: "rejected",
            ...(provider ? { provider } : {}),
            queue: batch.queue,
            retry_class: "none",
          });
          registerDiagnostic(
            executionCtx,
            env,
            queueDiagnosticReport(failure, {
              outcome: "rejected",
              ...(provider ? { provider } : {}),
              ...(isOutboxMessage(body)
                ? { topic: body.topic }
                : isProviderSyncMessage(body)
                  ? { topic: body.type }
                  : {}),
            }),
            scope.logContext,
          );
          return;
        }
        if (outcome === "ambiguous") {
          message.ack();
          await flow?.finish("succeeded");
          log("warn", scope.logContext, {
            attempts: message.attempts,
            ...(diagnostic ?? {}),
            event,
            job,
            latency_ms: latencyMs,
            message_id: message.id,
            outcome: "ambiguous",
            ...(provider ? { provider } : {}),
            queue: batch.queue,
            retry_class: "reconciliation",
          });
          registerDiagnostic(
            executionCtx,
            env,
            queueDiagnosticReport(failure, {
              outcome: "ambiguous",
              ...(provider ? { provider } : {}),
              ...(isOutboxMessage(body)
                ? { topic: body.topic }
                : isProviderSyncMessage(body)
                  ? { topic: body.type }
                  : {}),
            }),
            scope.logContext,
          );
          return;
        }
        await flow?.finish("failed");
        message.retry({
          delaySeconds: queueBackoffDelaySeconds(message.attempts),
        });
        log("error", scope.logContext, {
          attempts: message.attempts,
          ...(diagnostic ?? { error_code: "queue_job_failed" }),
          event,
          job,
          latency_ms: latencyMs,
          message_id: message.id,
          outcome: "retry",
          ...(provider ? { provider } : {}),
          queue: batch.queue,
          retry_class: "queue_backoff",
        });
        registerDiagnostic(
          executionCtx,
          env,
          queueDiagnosticReport(failure, {
            outcome: "retry",
            ...(provider ? { provider } : {}),
            ...(isOutboxMessage(body)
              ? { topic: body.topic }
              : isProviderSyncMessage(body)
                ? { topic: body.type }
                : {}),
          }),
          scope.logContext,
        );
      };
      if (provider && env.PUBLISH_BATCH_CONCURRENCY === "2") {
        const { consumePublishPartitions, partitionPublishBatch } = await import("./publish-batch");
        const partitions = await runDirectProgram(env, partitionPublishBatch(env, batch.messages));
        await consumePublishPartitions(partitions, consume);
      } else {
        for (const message of batch.messages) await consume(message);
      }
      if (eagerRelayPending) {
        scheduleEagerOutboxRelay(executionCtx, env, relayOutbox);
      }
    },

    async scheduled(_controller, bindings, executionCtx) {
      const env = { ...bindings };
      configureJobLogging(env);
      const startedAt = performance.now();
      const jobId = crypto.randomUUID();
      const scheduledScope: JobScope = jobScope(env, {
        jobId,
        source: "scheduled",
        traceId: jobId,
      });
      const scheduledContext = scheduledScope.logContext;
      const cron = _controller?.cron;
      const tierRuns: Record<ScheduledTier, boolean> = {
        daily: !cron || cron === SCHEDULED_TIERS.daily,
        hourly: !cron || cron === SCHEDULED_TIERS.hourly,
      };
      const dueWork = scheduledWork.filter((unit) => tierRuns[unit.tier]);
      const results: Record<string, unknown> = Object.fromEntries(
        scheduledWork.map((unit) => [unit.field, unit.empty]),
      );
      const failures: Array<{ cause: unknown; unit: ScheduledWorkName }> = [];
      for (const unit of dueWork) {
        const unitStartedAt = performance.now();
        const program = Effect.suspend(() => unit.run(env));
        const programExit = await runJobProgram(program, scheduledScope.runtimeLayer);
        if (programExit._tag === "Success") {
          results[unit.field] = programExit.value;
          log("info", scheduledContext, {
            event: "automation_scheduled",
            job: unit.name,
            latency_ms: elapsedMilliseconds(unitStartedAt),
            outcome: "succeeded",
            retry_class: "none",
          });
          continue;
        }
        const cause = recoverJobErrorCause(programExit.cause);
        failures.push({ cause, unit: unit.name });
      }
      const [firstFailure] = failures;
      if (firstFailure) {
        for (const failure of failures) {
          log("error", scheduledContext, {
            error_code: "scheduled_job_failed",
            event: "automation_scheduled",
            job: "scheduled_maintenance",
            latency_ms: elapsedMilliseconds(startedAt),
            outcome: "failed",
            scheduled_work: failure.unit,
            ...errorDiagnostic(failure.cause),
            retry_class: "platform_retry",
          });
          registerDiagnostic(
            executionCtx,
            env,
            scheduledDiagnosticReport(failure.cause, failure.unit),
            scheduledContext,
          );
        }
        throw firstFailure.cause;
      }
      const relayResult = isOutboxRelayResult(results.outbox)
        ? results.outbox
        : { claimed: 0, dead: 0, failed: 0, published: 0 };
      const retention = isRetentionResult(results.retention) ? results.retention : undefined;
      const partial =
        relayResult.failed > 0 || relayResult.dead > 0 || (retention?.errors ?? 0) > 0;
      log("info", scheduledContext, {
        ...results,
        event: "automation_scheduled",
        job: "scheduled_maintenance",
        latency_ms: elapsedMilliseconds(startedAt),
        outcome: partial ? "partial" : "ok",
        retry_class: partial ? "platform_retry" : "none",
      });
    },
  };
}
async function runDirectProgram<A, E>(
  env: AutomationEnv,
  program: Effect.Effect<A, E, QueuePublisher | PublishQueueResolver | ReplyWorkflowDispatcher>,
): Promise<A> {
  const scope = jobScope(env, {
    jobId: crypto.randomUUID(),
    source: "direct",
    traceId: createTraceId(),
  });
  const exit = await runJobProgram(program, scope.runtimeLayer);
  if (Exit.isSuccess(exit)) return exit.value;
  throw recoverJobErrorCause(exit.cause);
}

export class AutomationEntrypoint extends WorkerEntrypoint<AutomationEnv> {
  readonly #handler = createAutomationHandler();

  async relayOutbox(): Promise<OutboxRelayResult> {
    const env = { ...this.env };
    configureJobLogging(env);
    return runDirectProgram(env, runOutboxRelayProgram(env));
  }

  async requestCommentsSync(
    organizationId: string,
    distributionId: string | null,
  ): Promise<number> {
    const env = { ...this.env };
    configureJobLogging(env);
    const program = Effect.flatMap(
      Effect.tryPromise({
        catch: (cause) => classifyJobError(cause),
        try: () => import("./provider-sync"),
      }),
      (module) =>
        module.requestOnDemandCommentsSync(env, {
          distributionId,
          organizationId,
        }),
    );
    return runDirectProgram(env, program);
  }

  fetch(request: Request) {
    return this.#handler.fetch(request, this.env, this.ctx);
  }

  queue(batch: MessageBatch<unknown>) {
    return this.#handler.queue(batch, this.env, this.ctx);
  }

  scheduled(controller: ScheduledController) {
    return this.#handler.scheduled(controller, this.env, this.ctx);
  }
}

export default AutomationEntrypoint;
