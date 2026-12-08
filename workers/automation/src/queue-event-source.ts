import type * as cf from "@cloudflare/workers-types";
import {
  EventSource,
  type EventSourceService,
  type Message,
} from "@alchemy.run/cloudflare/Queues/EventSource";
import type { FunctionContext, FunctionListener } from "alchemy/Runtime/Function";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { isWorkerEvent, type WorkerEvent } from "alchemy/Workers/Workerd/WorkerEvent";
import { Cause, Effect, Layer, Option, Predicate, Stream } from "effect";

import { automationError } from "./errors";
import { workloadLogicalId, workloadNames, workloadQueueName } from "./queue-workloads";

type TrackedMessage<Body> = {
  readonly original: cf.Message<Body>;
  readonly wrapped: cf.Message<Body>;
  settled: boolean;
};

type QueueWorkerEvent<Body> = Omit<Extract<WorkerEvent, { type: "queue" }>, "input"> & {
  readonly input: cf.MessageBatch<Body>;
};

const isQueueWorkerEvent = <Body>(event: unknown): event is QueueWorkerEvent<Body> =>
  isWorkerEvent(event) && event.type === "queue";

const trackMessage = <Body>(message: cf.Message<Body>): TrackedMessage<Body> => {
  const tracked: TrackedMessage<Body> = {
    original: message,
    settled: false,
    wrapped: {
      ack: () => {
        message.ack();
        tracked.settled = true;
      },
      attempts: message.attempts,
      body: message.body,
      id: message.id,
      retry: (options) => {
        tracked.settled = true;
        message.retry(options);
      },
      timestamp: message.timestamp,
    },
  };
  return tracked;
};

const hasWorkerdListen = (runtime: object): runtime is FunctionContext =>
  typeof (runtime as { readonly listen?: unknown }).listen === "function";

const runtimeContext = Effect.map(Effect.serviceOption(RuntimeContext), Option.getOrUndefined);

const environmentName = (env: object) =>
  "ENVIRONMENT" in env && Predicate.isString(env.ENVIRONMENT) ? env.ENVIRONMENT : undefined;

export const AutomationQueueEventSourceLive = Layer.succeed(
  EventSource,
  (() => {
    const service: EventSourceService = <Body = unknown>(
      queue: Parameters<EventSourceService>[0],
      _props: Parameters<EventSourceService>[1],
      // oxlint-disable-next-line typescript/no-explicit-any -- EventSourceService requires the listener effect requirements to be any because registration captures them.
      process: (stream: Stream.Stream<Message<Body>>) => Effect.Effect<void, unknown, any>,
    ) =>
      Effect.gen(function* () {
        const runtime = yield* runtimeContext;
        if (runtime === undefined || !hasWorkerdListen(runtime)) {
          return yield* Effect.die(
            new TypeError("queue event source requires a workerd function context"),
          );
        }
        const QueueName = yield* queue.queueName;
        const listener = ((event) => {
          if (!isQueueWorkerEvent<Body>(event)) return;
          const batch = event.input;
          return Effect.gen(function* () {
            const queueName = yield* QueueName;
            const workload = workloadNames.find(
              (name) => workloadLogicalId(name, "Queue") === queue.LogicalId,
            );
            const environment = Predicate.isObject(event.env)
              ? environmentName(event.env)
              : undefined;
            const expectedQueue = Predicate.isString(queueName)
              ? queueName
              : workload !== undefined && environment !== undefined
                ? workloadQueueName(workload, environment)
                : undefined;
            if (batch.queue !== expectedQueue) return;
            const tracked = batch.messages.map((message) => trackMessage(message));
            yield* process(Stream.fromIterable(tracked.map((entry) => entry.wrapped))).pipe(
              Effect.mapError(automationError("queue handler failed")),
              Effect.tap(() =>
                Effect.sync(() => {
                  for (const entry of tracked) {
                    if (!entry.settled) entry.original.ack();
                  }
                }),
              ),
              Effect.onError((cause) =>
                Effect.logError(
                  `[EventSource] handler failed on queue "${expectedQueue}": ${Cause.pretty(cause)}`,
                ).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      for (const entry of tracked) {
                        if (!entry.settled) entry.original.retry();
                      }
                    }),
                  ),
                ),
              ),
              Effect.ignoreCause,
            );
          });
        }) as FunctionListener<void, never>;
        yield* runtime.listen(listener);
      });
    return service;
  })(),
);
