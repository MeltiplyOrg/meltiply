import { Effect } from "effect";
import type { errorDiagnostic, LogContext, RetryClass } from "@meltiply/observability";
import { log } from "@meltiply/observability";

import type { OutboxMessage } from "./messages";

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
