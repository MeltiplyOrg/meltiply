import {
  tracing,
  WorkerEntrypoint,
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import {
  addNativeFollowsFromLink,
  createTraceId,
  elapsedMilliseconds,
  errorDiagnostic,
  parseTraceparent,
  registerNativeTracing,
  withNativeSpan,
} from "@meltiply/observability";
import { Cause, Effect, Exit } from "effect";

import {
  classifyJobError,
  configureJobLogging,
  exitToJobOutcome,
  jobScope,
  runJobProgram,
  type AutomationJobError,
  type JobScope,
} from "./effect/index";
import type { AutomationEnv } from "./env";
import { toError } from "./errors";
import {
  isReplyWorkflowPayload,
  replyWorkflowMessage,
  type ReplyWorkflowPayload,
} from "./messages";
import {
  createAutomationHandler,
  runDirectProgram,
  runOutboxRelayProgram,
  scheduleEagerOutboxRelay,
} from "./handler";
import type { OutboxRelayResult } from "./outbox";
import { queueDiagnosticReport, registerDiagnostic } from "./diagnostic-reporting";
import { logReplyWorkflowStep } from "./trace";
import type { ProviderService } from "@meltiply/providers";

registerNativeTracing(tracing);

function correlationTraceId(payload: ReplyWorkflowPayload): string {
  return (
    parseTraceparent(payload.traceparent)?.traceId ??
    createTraceId(undefined, payload.request_id ?? payload.event_id)
  );
}

function replyWorkflowFailure(exit: Exit.Exit<unknown, unknown>): Error {
  return Exit.isSuccess(exit)
    ? new Error("reply workflow step failed")
    : toError(Cause.squash(exit.cause));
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
      addNativeFollowsFromLink(span, event.payload.traceparent);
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
export { createAutomationHandler, runDirectProgram } from "./handler";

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
