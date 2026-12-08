import {
  addNativeFollowsFromLink,
  createTraceId,
  elapsedMilliseconds,
  errorDiagnostic,
  parseTraceparent,
  withNativeSpan,
} from "@meltiply/observability";
import type { ProviderService } from "@meltiply/providers";
import { Cause, Effect, Exit, Predicate } from "effect";

import { queueDiagnosticReport, registerDiagnostic } from "./diagnostic-reporting";
import {
  classifyJobError,
  exitToJobOutcome,
  jobScope,
  runJobProgram,
  type AutomationJobError,
  type JobScope,
} from "./effect/index";
import type { AutomationEnv } from "./env";
import { toError } from "./errors";
import { replyWorkflowMessage, type ReplyWorkflowPayload } from "./messages";
import { scheduleEagerOutboxRelay, type WaitUntilExecutionContext } from "./handler-support";
import { logReplyWorkflowStep } from "./trace";

export const replyWorkflowStepName = "deliver or reconcile provider reply";
export const replyWorkflowStepConfig = {
  retries: { backoff: "exponential", delay: "15 seconds", limit: 10 },
  timeout: "5 minutes",
} as const;

export interface ReplyWorkflowRunEvent {
  readonly instanceId: string;
  readonly payload: ReplyWorkflowPayload;
}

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
  event: ReplyWorkflowRunEvent,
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
  executionCtx: WaitUntilExecutionContext | undefined,
  scope: JobScope,
  startedAt: number,
  exit: Exit.Exit<unknown, unknown>,
) {
  const mapped = exitToJobOutcome(exit);
  const latencyMs = elapsedMilliseconds(startedAt);
  if (mapped.outcome === "processed") {
    const outcome =
      Exit.isSuccess(exit) && Predicate.isString(exit.value) ? exit.value : "processed";
    logReplyWorkflowStep("info", scope.logContext, { latencyMs, outcome, retryClass: "none" });
    scheduleEagerOutboxRelay(executionCtx, env);
    return { outcome };
  }
  if (mapped.outcome === "ambiguous" || mapped.outcome === "rejected") {
    logReplyWorkflowStep("warn", scope.logContext, {
      diagnostic: mapped.diagnostic,
      errorCode: `reply_workflow_step_${mapped.outcome}`,
      latencyMs,
      outcome: mapped.outcome,
      retryClass: mapped.outcome === "ambiguous" ? "reconciliation" : "none",
    });
    return { outcome: mapped.outcome };
  }
  const cause = replyWorkflowFailure(exit);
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

export async function withWaitUntilLifetime<A>(
  run: (executionCtx: WaitUntilExecutionContext) => Promise<A>,
): Promise<A> {
  const registered: Promise<unknown>[] = [];
  const executionCtx: WaitUntilExecutionContext = {
    waitUntil(promise) {
      registered.push(Promise.resolve(promise));
    },
  };
  try {
    return await run(executionCtx);
  } finally {
    await Promise.allSettled(registered);
  }
}

export const runReplyWorkflowStepWithLifetime = (
  event: ReplyWorkflowRunEvent,
  env: AutomationEnv,
) => withWaitUntilLifetime((executionCtx) => runReplyWorkflowStep(event, env, executionCtx));

export async function runReplyWorkflowStep(
  event: ReplyWorkflowRunEvent,
  env: AutomationEnv,
  executionCtx: WaitUntilExecutionContext | undefined,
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
