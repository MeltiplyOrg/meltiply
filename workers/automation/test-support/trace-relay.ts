import { Effect, Layer, Predicate } from "effect";

import { createPublishQueueResolverTest, createQueuePublisherTest } from "../src/effect/index";
import { relayOutbox } from "../src/outbox";
import { createFakeOutboxRepository, FakeOutboxStore } from "../src/repositories/outbox-repository";

export async function relayTraceparentForVerification(
  upstreamTraceparent: string,
): Promise<string | null> {
  let relayCarrier: string | null = null;
  const emptyQueueMetrics = { backlogBytes: 0, backlogCount: 0 };
  const queueBinding: Queue<unknown> = {
    metrics: async () => emptyQueueMetrics,
    send: async () => ({ metadata: { metrics: emptyQueueMetrics } }),
    sendBatch: async () => ({ metadata: { metrics: emptyQueueMetrics } }),
  };
  const store = new FakeOutboxStore();
  store.events.push({
    aggregate_id: "00000000-0000-4000-8000-000000000002",
    attempt_count: 0,
    id: "00000000-0000-4000-8000-000000000003",
    last_error: null,
    next_attempt_at: null,
    org_id: "00000000-0000-4000-8000-000000000001",
    payload: { traceparent: upstreamTraceparent },
    platform: null,
    scheduled_at: null,
    state: "pending",
    topic: "asset.processing.requested",
  });
  const layer = Layer.mergeAll(
    createQueuePublisherTest({
      sendBatch: (_queue, messages) =>
        Effect.sync(() => {
          for (const { body } of messages) {
            if ("traceparent" in body && Predicate.isString(body.traceparent)) {
              relayCarrier = body.traceparent;
            }
          }
        }),
    }),
    createPublishQueueResolverTest(),
  );
  await Effect.runPromise(
    Effect.provide(
      relayOutbox(
        {
          ASSET_PROCESSING_QUEUE: queueBinding,
          ENVIRONMENT: "test",
          VERSION: "verify",
        },
        1,
        { repository: createFakeOutboxRepository(store) },
      ),
      layer,
    ),
  );
  return relayCarrier;
}
