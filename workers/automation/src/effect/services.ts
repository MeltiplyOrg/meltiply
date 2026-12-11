import { Context, Effect, Layer } from "effect";
import { activeNativeTraceContext, traceparentFromNativeContext } from "@meltiply/observability";
import { isPlatform, type Platform } from "@meltiply/domain";
import type { AutomationEnv } from "../env";
import { AutomationError, automationError } from "../errors";
import {
  assetWorkflowPayload,
  replyWorkflowPayload,
  type OutboxMessage,
  type ProviderSyncMessage,
} from "../messages";
import { publishingQueueFor } from "../publish-queues";
import { queueBindingFor } from "../queue-bindings";
import type { WorkloadName } from "../queue-workloads";

function workflowTraceparent(message: OutboxMessage) {
  const active = activeNativeTraceContext();
  return active ? traceparentFromNativeContext(active) : message.traceparent;
}

interface QueuePublisherShape {
  readonly send: (
    queue: WorkloadName,
    message: OutboxMessage | ProviderSyncMessage,
    options?: { delaySeconds?: number },
  ) => Effect.Effect<void, AutomationError>;
  readonly sendBatch: (
    queue: WorkloadName,
    messages: ReadonlyArray<{
      body: OutboxMessage | ProviderSyncMessage;
      delaySeconds?: number;
    }>,
  ) => Effect.Effect<void, AutomationError>;
}

export class QueuePublisher extends Context.Service<QueuePublisher, QueuePublisherShape>()(
  "QueuePublisher",
) {}

interface PublishQueueResolverShape {
  readonly queueFor: (platform: Platform) => Effect.Effect<WorkloadName, AutomationError>;
}

export class PublishQueueResolver extends Context.Service<
  PublishQueueResolver,
  PublishQueueResolverShape
>()("PublishQueueResolver") {}

interface ReplyWorkflowDispatcherShape {
  readonly enqueue: (message: OutboxMessage) => Effect.Effect<"enqueued", AutomationError>;
}

export class ReplyWorkflowDispatcher extends Context.Service<
  ReplyWorkflowDispatcher,
  ReplyWorkflowDispatcherShape
>()("ReplyWorkflowDispatcher") {}

interface AssetWorkflowDispatcherShape {
  readonly enqueue: (message: OutboxMessage) => Effect.Effect<"enqueued", AutomationError>;
}

export class AssetWorkflowDispatcher extends Context.Service<
  AssetWorkflowDispatcher,
  AssetWorkflowDispatcherShape
>()("AssetWorkflowDispatcher") {}

export function createQueuePublisherLive(env: AutomationEnv): Layer.Layer<QueuePublisher> {
  return Layer.succeed(QueuePublisher, {
    send: (workload, message, options) =>
      Effect.tryPromise({
        catch: automationError("queue send failed"),
        try: () =>
          options?.delaySeconds !== undefined && options.delaySeconds !== null
            ? queueBindingFor(env, workload).send(message, { delaySeconds: options.delaySeconds })
            : queueBindingFor(env, workload).send(message),
      }),
    sendBatch: (workload, messages) =>
      Effect.tryPromise({
        catch: automationError("queue send batch failed"),
        try: () =>
          queueBindingFor(env, workload).sendBatch(
            messages.map((entry) =>
              entry.delaySeconds !== undefined && entry.delaySeconds !== null
                ? {
                    body: entry.body,
                    delaySeconds: entry.delaySeconds,
                  }
                : { body: entry.body },
            ),
          ),
      }),
  });
}

export const PublishQueueResolverLive: Layer.Layer<PublishQueueResolver> = Layer.succeed(
  PublishQueueResolver,
  {
    queueFor: (platform) =>
      Effect.try({
        catch: (cause) =>
          new AutomationError({
            cause,
            message: `${platform} publish Queue binding is unavailable`,
          }),
        try: () => {
          if (!isPlatform(platform)) throw new TypeError("unknown publish platform");
          return publishingQueueFor(platform);
        },
      }),
  },
);

function enqueueWorkflow<P>(
  workflow: Workflow<P> | undefined,
  label: string,
  instance: WorkflowInstanceCreateOptions<P>,
): Effect.Effect<"enqueued", AutomationError> {
  if (!workflow) {
    return Effect.fail(
      new AutomationError({ message: `${label} Workflow binding is unavailable` }),
    );
  }
  return Effect.map(
    Effect.tryPromise({
      catch: automationError(`${label} Workflow createBatch failed`),
      try: () => workflow.createBatch([instance]),
    }),
    () => "enqueued" as const,
  );
}

const workflowRetention = {
  errorRetention: "7 days",
  successRetention: "1 day",
} as const;

export function createReplyWorkflowDispatcherLive(
  env: AutomationEnv,
): Layer.Layer<ReplyWorkflowDispatcher> {
  return Layer.succeed(ReplyWorkflowDispatcher, {
    enqueue: (message) =>
      enqueueWorkflow(env.REPLY_WORKFLOW, "reply", {
        id: `reply-${message.event_id}`,
        params: {
          ...replyWorkflowPayload(message),
          traceparent: workflowTraceparent(message),
        },
        retention: workflowRetention,
      }),
  });
}

export function createAssetWorkflowDispatcherLive(
  env: AutomationEnv,
): Layer.Layer<AssetWorkflowDispatcher> {
  return Layer.succeed(AssetWorkflowDispatcher, {
    enqueue: (message) =>
      enqueueWorkflow(env.ASSET_WORKFLOW, "asset", {
        id: `asset-${message.event_id}`,
        params: {
          ...assetWorkflowPayload(message),
          traceparent: workflowTraceparent(message),
        },
        retention: workflowRetention,
      }),
  });
}

export function createQueuePublisherTest(
  impl?: Partial<QueuePublisherShape>,
): Layer.Layer<QueuePublisher> {
  return Layer.succeed(QueuePublisher, {
    send:
      impl?.send ??
      (() =>
        Effect.fail(new AutomationError({ message: "QueuePublisher.send is not configured" }))),
    sendBatch:
      impl?.sendBatch ??
      (() =>
        Effect.fail(
          new AutomationError({ message: "QueuePublisher.sendBatch is not configured" }),
        )),
  });
}

export function createPublishQueueResolverTest(
  impl?: Partial<PublishQueueResolverShape>,
): Layer.Layer<PublishQueueResolver> {
  return Layer.succeed(PublishQueueResolver, {
    queueFor:
      impl?.queueFor ??
      (() =>
        Effect.fail(
          new AutomationError({ message: "PublishQueueResolver.queueFor is not configured" }),
        )),
  });
}

export function createReplyWorkflowDispatcherTest(
  impl?: Partial<ReplyWorkflowDispatcherShape>,
): Layer.Layer<ReplyWorkflowDispatcher> {
  return Layer.succeed(ReplyWorkflowDispatcher, {
    enqueue:
      impl?.enqueue ??
      (() =>
        Effect.fail(
          new AutomationError({ message: "ReplyWorkflowDispatcher.enqueue is not configured" }),
        )),
  });
}
