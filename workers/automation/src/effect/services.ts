import { Context, Effect, Layer } from "effect";
import { activeNativeTraceContext, traceparentFromNativeContext } from "@meltiply/observability";
import { isPlatform, type Platform } from "@meltiply/domain";
import type { AutomationEnv } from "../env";
import { AutomationError, automationError } from "../errors";
import { replyWorkflowPayload, type OutboxMessage, type ProviderSyncMessage } from "../messages";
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

export function createReplyWorkflowDispatcherLive(
  env: AutomationEnv,
): Layer.Layer<ReplyWorkflowDispatcher> {
  return Layer.succeed(ReplyWorkflowDispatcher, {
    enqueue: (message) => {
      const workflow = env.REPLY_WORKFLOW;
      if (!workflow) {
        return Effect.fail(
          new AutomationError({ message: "reply Workflow binding is unavailable" }),
        );
      }
      return Effect.map(
        Effect.tryPromise({
          catch: automationError("reply Workflow createBatch failed"),
          try: () =>
            workflow.createBatch([
              {
                id: `reply-${message.event_id}`,
                params: {
                  ...replyWorkflowPayload(message),
                  traceparent: workflowTraceparent(message),
                },
                retention: {
                  errorRetention: "7 days",
                  successRetention: "1 day",
                },
              },
            ]),
        }),
        () => "enqueued" as const,
      );
    },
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
