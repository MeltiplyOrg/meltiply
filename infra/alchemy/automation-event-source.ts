import { Consumer } from "@alchemy.run/cloudflare/Queues/Consumer";
import {
  EventSource,
  toConsumerSettings,
  type EventSourceService,
} from "@alchemy.run/cloudflare/Queues/EventSource";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  workloadLogicalId,
  workloadNames,
  workloadSettings,
} from "../../workers/automation/src/queue-workloads";
import { QueueConsumer } from "./queue-consumer";

const ambientEffect = <R>(
  effect: Effect.Effect<void, never, R>,
): Effect.Effect<void, never, never> => effect as Effect.Effect<void, never, never>;

const workloadForLogicalId = (logicalId: string) =>
  workloadNames.find((workload) => workloadLogicalId(workload, "Queue") === logicalId);

const deadLetterQueueName = (
  deadLetterQueue: Parameters<EventSourceService>[1]["deadLetterQueue"],
) => (typeof deadLetterQueue === "string" ? deadLetterQueue : deadLetterQueue?.queueName);

export const automationQueueEventSourceDeploy = (options: {
  readonly attachConsumers: boolean;
  readonly dev: boolean;
}) =>
  Layer.effect(
    EventSource,
    Effect.gen(function* () {
      const host = yield* Worker;
      const service: EventSourceService = (queue, props, _process) =>
        Effect.gen(function* () {
          // Bind each queue's physical name into the Worker's runtime env so
          // AutomationQueueEventSourceLive matches `batch.queue` when
          // `ENVIRONMENT` differs from the Alchemy stage (such as `local`).
          const queueNameBinding = yield* queue.queueName;
          void queueNameBinding;
          if (!options.attachConsumers) return;
          const workload = workloadForLogicalId(queue.LogicalId);
          if (!workload) {
            return yield* Effect.die(
              new TypeError(`queue ${queue.LogicalId} is not an automation workload queue`),
            );
          }
          const logicalId = workloadLogicalId(workload, "WorkerConsumer");
          const deadLetterQueue = deadLetterQueueName(props.deadLetterQueue);
          if (options.dev) {
            yield* ambientEffect(
              Consumer(logicalId, {
                queueId: queue.queueId,
                scriptName: host.workerName,
                settings: toConsumerSettings(props),
                ...(deadLetterQueue === undefined ? {} : { deadLetterQueue }),
              }),
            );
            return;
          }
          yield* ambientEffect(
            QueueConsumer(logicalId, {
              queueId: queue.queueId,
              type: "worker",
              scriptName: host.workerName,
              settings: workloadSettings(workload),
              ...(deadLetterQueue === undefined ? {} : { deadLetterQueue }),
            }),
          );
        });
      return service;
    }),
  );
