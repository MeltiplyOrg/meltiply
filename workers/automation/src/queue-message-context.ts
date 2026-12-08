import { PLATFORM_IDS } from "@meltiply/domain";
import { createTraceId, parseTraceparent } from "@meltiply/observability";
import { Predicate } from "effect";

import type { AutomationEnv } from "./env";
import { flowDatabaseAvailable, flowExplorerEnabled, flowRecorderFor } from "./flow-observability";
import {
  isOutboxMessage,
  isProviderSyncMessage,
  type OutboxMessage,
  type ProviderSyncMessage,
} from "./messages";

const publishQueuePattern = new RegExp(`publish-(${PLATFORM_IDS.join("|")})(?:-|$)`);

export type ParsedQueueBody =
  | { readonly kind: "provider_sync"; readonly message: ProviderSyncMessage }
  | { readonly kind: "outbox"; readonly message: OutboxMessage }
  | { readonly kind: "unsupported"; readonly organizationId: string | undefined };

function hasStringOrganizationId(body: object): body is { organization_id: string } {
  return "organization_id" in body && Predicate.isString(body.organization_id);
}

export function parseQueueBody(message: Message<unknown>): ParsedQueueBody {
  const { body } = message;
  if (isProviderSyncMessage(body)) {
    return { kind: "provider_sync", message: body };
  }
  if (isOutboxMessage(body)) {
    return { kind: "outbox", message: body };
  }
  return {
    kind: "unsupported",
    organizationId:
      Predicate.isObject(body) && hasStringOrganizationId(body) ? body.organization_id : undefined,
  };
}

export function queueCorrelation(parsed: ParsedQueueBody, messageId: string) {
  const jobId = parsed.kind === "unsupported" ? messageId : parsed.message.event_id;
  const requestId =
    parsed.kind === "provider_sync"
      ? parsed.message.event_id
      : parsed.kind === "outbox"
        ? (parsed.message.request_id ?? undefined)
        : undefined;
  const traceparent =
    parsed.kind === "outbox" ? parseTraceparent(parsed.message.traceparent) : null;
  return {
    jobId,
    requestId,
    traceId: traceparent?.traceId ?? createTraceId(undefined, requestId ?? jobId),
  };
}

export function queueEvent(parsed: ParsedQueueBody): string {
  if (parsed.kind === "provider_sync") return "provider_sync_job";
  if (parsed.kind === "outbox") {
    const { topic } = parsed.message;
    if (topic.startsWith("distribution.")) return "distribution_job";
    if (topic === "channel.revocation.requested") return "channel_revocation_job";
    if (topic === "comment.reply.requested") return "reply_job";
    if (topic === "notification.delivery.requested") return "notification_job";
    return "asset_job";
  }
  return "unsupported_queue_message";
}

export function queueJob(parsed: ParsedQueueBody): string {
  if (parsed.kind === "provider_sync") return parsed.message.workload;
  if (parsed.kind === "outbox") return parsed.message.topic;
  return "unsupported";
}

export function queueTopic(parsed: ParsedQueueBody): string | undefined {
  if (parsed.kind === "outbox") return parsed.message.topic;
  if (parsed.kind === "provider_sync") return parsed.message.type;
  return undefined;
}

export function queueOrganizationId(parsed: ParsedQueueBody): string | undefined {
  if (parsed.kind === "outbox") return parsed.message.organization_id;
  if (parsed.kind === "unsupported") return parsed.organizationId;
  return hasStringOrganizationId(parsed.message) ? parsed.message.organization_id : undefined;
}

export function queueProvider(queue: string): string | undefined {
  return publishQueuePattern.exec(queue)?.[1];
}

export async function beginQueueFlow(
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
  const processStepId = await recorder.recordStep({
    nodeKey: input.event === "reply_job" ? "workflow" : "automation",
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
          : { errorCode: "queue_job_failed", retryable: true, status: "failed" as const };
      for (const stepId of stepIds) {
        await recorder.finishStep(stepId, stepOutcome);
      }
      await recorder.finishRun(runId, stepOutcome);
    },
  };
}
