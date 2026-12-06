import { Effect } from "effect";
import {
  continueTraceContext,
  createTraceId,
  type errorDiagnostic,
  exportOtlpSpan,
  formatTraceparent,
  log,
  parseTraceparent,
  type LogContext,
  type RetryClass,
  type StartedTraceContext,
} from "@meltiply/observability";

import type { AutomationEnv } from "./env";
import { replyWorkflowMessage, type OutboxMessage, type ReplyWorkflowPayload } from "./messages";

export interface QueueTraceRotation {
  readonly consumerContext: StartedTraceContext;
  readonly inheritedTraceparent: string | null;
  readonly processCarrier: string;
  readonly processContext: StartedTraceContext;
}

export interface ReplyWorkflowTrace {
  readonly carrier: string;
  readonly context: StartedTraceContext;
  readonly exportable: boolean;
  readonly message: OutboxMessage;
  readonly traceId: string;
}

interface QueueTraceExportInput {
  readonly attempts: number;
  readonly consumerContext: StartedTraceContext;
  readonly endTimeMs: number;
  readonly eventId: string;
  readonly failed: boolean;
  readonly messageId: string;
  readonly processContext: StartedTraceContext;
  readonly queue: string;
  readonly startTimeMs: number;
  readonly topic: string;
}

interface ReplyWorkflowSpanInput {
  readonly context: StartedTraceContext;
  readonly endTimeMs: number;
  readonly eventId: string;
  readonly instanceId: string;
  readonly startTimeMs: number;
  readonly succeeded: boolean;
}

interface ReplyWorkflowLogInput {
  readonly diagnostic?: {
    readonly error?: ReturnType<typeof errorDiagnostic>["error"];
    readonly error_code?: string;
  };
  readonly errorCode?: string;
  readonly latencyMs: number;
  readonly outcome: string;
  readonly retryClass: RetryClass;
}

export function logReplyWorkflowStep(
  level: "error" | "info" | "warn",
  context: LogContext,
  input: ReplyWorkflowLogInput,
): void {
  log(level, context, {
    ...(input.diagnostic ?? {}),
    ...(input.errorCode ? { error_code: input.errorCode } : {}),
    event: "reply_workflow_step",
    job: "reply_delivery",
    latency_ms: input.latencyMs,
    outcome: input.outcome,
    retry_class: input.retryClass,
  });
}

export function rotateQueueTrace(traceparent: string | null | undefined): QueueTraceRotation {
  const inheritedTraceparent = traceparent && parseTraceparent(traceparent) ? traceparent : null;
  const consumerContext = continueTraceContext(inheritedTraceparent);
  const processContext = continueTraceContext(formatTraceparent(consumerContext));
  return {
    consumerContext,
    inheritedTraceparent,
    processCarrier: formatTraceparent(processContext),
    processContext,
  };
}

export function rotateReplyWorkflowTrace(payload: ReplyWorkflowPayload): ReplyWorkflowTrace {
  const incoming = parseTraceparent(payload.traceparent);
  const context = continueTraceContext(payload.traceparent);
  const carrier = formatTraceparent(context);
  return {
    carrier,
    context,
    exportable: incoming !== null,
    message: { ...replyWorkflowMessage(payload), traceparent: carrier },
    traceId: incoming?.traceId ?? createTraceId(undefined, payload.request_id ?? payload.event_id),
  };
}

export async function exportQueueTraceSpans(
  env: AutomationEnv,
  input: QueueTraceExportInput,
): Promise<void> {
  const status = input.failed ? "error" : "ok";
  const baseAttributes = {
    "messaging.destination.name": input.queue,
    "messaging.message.id": input.messageId,
    "messaging.system": "cloudflare_queues",
    "meltiply.outbox.event_id": input.eventId,
    "meltiply.outbox.topic": input.topic,
  } as const;
  await Promise.all([
    exportOtlpSpan(env, {
      attributes: {
        ...baseAttributes,
        "messaging.operation": "process",
        "meltiply.queue.attempts": input.attempts,
      },
      endTimeMs: input.endTimeMs,
      kind: 1,
      name: `distribution.process ${input.topic}`,
      parentSpanId: input.consumerContext.spanId,
      service: "automation",
      spanId: input.processContext.spanId,
      startTimeMs: input.startTimeMs,
      status,
      traceFlags: input.processContext.traceFlags,
      traceId: input.processContext.traceId,
    }),
    exportOtlpSpan(env, {
      attributes: { ...baseAttributes, "messaging.operation": "receive" },
      endTimeMs: input.endTimeMs,
      kind: 5,
      name: `queue.consume ${input.queue}`,
      ...(input.consumerContext.parentSpanId
        ? { parentSpanId: input.consumerContext.parentSpanId }
        : {}),
      service: "automation",
      spanId: input.consumerContext.spanId,
      startTimeMs: input.startTimeMs,
      status,
      traceFlags: input.consumerContext.traceFlags,
      traceId: input.consumerContext.traceId,
    }),
  ]).then(() => undefined);
}

export async function exportReplyWorkflowSpan(
  env: AutomationEnv,
  input: ReplyWorkflowSpanInput,
): Promise<void> {
  await exportOtlpSpan(env, {
    attributes: {
      "meltiply.outbox.event_id": input.eventId,
      "meltiply.workflow": "reply",
      "meltiply.workflow.instance_id": input.instanceId,
    },
    endTimeMs: input.endTimeMs,
    kind: 1,
    name: "reply.workflow",
    ...(input.context.parentSpanId ? { parentSpanId: input.context.parentSpanId } : {}),
    service: "automation",
    spanId: input.context.spanId,
    startTimeMs: input.startTimeMs,
    status: input.succeeded ? "ok" : "error",
    traceFlags: input.context.traceFlags,
    traceId: input.context.traceId,
  });
}

export function withDistributionOutcomeSpan<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  operation: "cancel" | "publish" | "reconcile",
  message: OutboxMessage,
  platform: string,
): Effect.Effect<A, E, R> {
  return effect.pipe(
    Effect.withSpan("distribution.outcome.write", {
      attributes: {
        "meltiply.distribution.operation": operation,
        "meltiply.outbox.topic": message.topic,
        "meltiply.provider": platform,
      },
    }),
  );
}
