import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer } from "effect";

import {
  AutomationWorker,
  automationWorkerImplementation,
} from "../../../workers/automation/src/alchemy-worker";
import { RetryableJobError } from "../../../workers/automation/src/effect/index";
import type { OutboxMessage } from "../../../workers/automation/src/messages";
import { AutomationQueueEventSourceLive } from "../../../workers/automation/src/queue-event-source";

type ProbeDelivery = {
  readonly eventId: string;
  readonly outcome: "processed" | "retry";
  readonly receivedAt: number;
};

const retried = new Set<string>();

const reportProbeDelivery = (url: string, delivery: ProbeDelivery) =>
  Effect.tryPromise({
    catch: (cause) =>
      new RetryableJobError({
        cause: cause instanceof Error ? cause.name : undefined,
        message: "queue probe callback failed",
      }),
    try: async () => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(delivery),
      });
      if (!response.ok)
        throw new TypeError(`queue probe callback returned HTTP ${response.status}`);
    },
  });

const probeAssetProcessor = {
  process: (message: OutboxMessage) => {
    const shouldRetry =
      message.payload["queue_probe"] === "retry" && !retried.has(message.event_id);
    if (shouldRetry) retried.add(message.event_id);
    const delivery = {
      eventId: message.event_id,
      outcome: shouldRetry ? ("retry" as const) : ("processed" as const),
      receivedAt: Date.now(),
    };
    const callbackUrl = message.payload["queue_probe_callback_url"];
    const report =
      typeof callbackUrl === "string"
        ? reportProbeDelivery(callbackUrl, delivery).pipe(
            Effect.catch((error) =>
              Effect.logWarning("queue_probe_callback_failed", error.message),
            ),
          )
        : Effect.void;
    const outcome = shouldRetry
      ? Effect.fail(new RetryableJobError({ message: "queue probe transient failure" }))
      : Effect.succeed("processed" as const);
    return Effect.andThen(report, outcome);
  },
  runMaintenance: Effect.succeed({
    cleanup_errors: 0,
    expired_sessions: 0,
    orphan_assets_claimed: 0,
    reconciliation_events: 0,
    stale_writing_objects_deleted: 0,
    terminal_sessions_reclaimed: 0,
    usage_rows: 0,
  }),
};

const implementation = automationWorkerImplementation({
  assetProcessorFor: () => probeAssetProcessor,
  assetWorkflowEnqueue: (_env, message) =>
    Effect.map(probeAssetProcessor.process(message), () => "enqueued" as const),
});

const runtimeLayers = Layer.mergeAll(
  Cloudflare.Queues.WriteQueueBinding,
  Cloudflare.Telemetry(),
  Cloudflare.Workers.CronEventSourceLive,
);

export const makeAutomationQueueProbeWorkerLive = <R>(
  eventSource: Layer.Layer<Cloudflare.Queues.EventSource, never, R>,
) =>
  AutomationWorker.make(
    { main: import.meta.url },
    implementation.pipe(Effect.provide(Layer.mergeAll(runtimeLayers, eventSource))),
  );

export default makeAutomationQueueProbeWorkerLive(AutomationQueueEventSourceLive);
