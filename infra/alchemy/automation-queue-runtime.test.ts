import { expect } from "bun:test";
import { createServer } from "node:http";
import * as Alchemy from "alchemy";
import { inMemoryState } from "alchemy";
import * as Test from "@alchemy.run/test/Bun";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import AutomationQueueProducerLive, {
  AutomationQueueProducer,
} from "./test-fixtures/automation-queue-producer-worker";
import { makeAutomationQueueProbeWorkerLive } from "./test-fixtures/automation-queue-probe-worker";
import { automationQueueEventSourceDeploy } from "./automation-event-source";
import { dnsStageSuffix } from "./dns-stage";
import { queueResources } from "./queues";
import { meltiplyProviders } from "./stack";
import { parseStageName } from "./stages";
import { meltiplyWorkerCompatibility, meltiplyWorkerObservability } from "./worker-defaults";
import { workloadBindingNames } from "../../workers/automation/src/queue-workloads";
import { AutomationWorker } from "../../workers/automation/src/alchemy-worker";

const stageName = "dev_queue_runtime";
const { test, deploy, destroy } = Test.make({
  providers: meltiplyProviders,
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: stageName,
});

const queueRuntimeStack = Alchemy.Stack(
  "meltiply-automation-queue-runtime-harness",
  {
    providers: meltiplyProviders,
    state: inMemoryState(),
  },
  Effect.gen(function* () {
    const stage = parseStageName(stageName);
    const queues = yield* queueResources(stage, {
      attachConsumers: true,
      deliveryPaused: false,
    });
    const suffix = dnsStageSuffix(stage);
    const consumer = yield* AutomationWorker;
    consumer.Props = {
      ...consumer.Props,
      name: `meltiply-automation-queue-${suffix}`,
      compatibility: meltiplyWorkerCompatibility,
      observability: meltiplyWorkerObservability,
      workersDev: true,
      env: {
        ...Object.fromEntries(
          queues.map((entry) => [workloadBindingNames[entry.workload], entry.queue]),
        ),
        ENVIRONMENT: stage.stage,
        LOG_SAMPLE_RATE: "0",
        REPORTING_FORCED_OFF: "true",
        VERSION: "queue-runtime-test",
      },
    };
    const producer = yield* AutomationQueueProducer;
    producer.Props = {
      ...producer.Props,
      name: `meltiply-queue-producer-${suffix}`,
      compatibility: meltiplyWorkerCompatibility,
      workersDev: true,
    };
    return { consumer, producer };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        makeAutomationQueueProbeWorkerLive(
          automationQueueEventSourceDeploy({ attachConsumers: true, dev: true }),
        ),
        AutomationQueueProducerLive,
      ),
    ),
  ),
);

type ProbeDelivery = {
  readonly eventId: string;
  readonly outcome: "processed" | "retry";
  readonly receivedAt: number;
};

type ProbeReceiver = {
  readonly close: () => Promise<void>;
  readonly completion: Promise<readonly ProbeDelivery[]>;
  readonly origin: string;
};

const isProbeDelivery = (value: unknown): value is ProbeDelivery => {
  if (typeof value !== "object" || value === null) return false;
  if (!("eventId" in value) || typeof value.eventId !== "string") return false;
  if (!("outcome" in value) || (value.outcome !== "processed" && value.outcome !== "retry")) {
    return false;
  }
  return "receivedAt" in value && typeof value.receivedAt === "number";
};

const startProbeReceiver = async (eventId: string): Promise<ProbeReceiver> => {
  const completion = Promise.withResolvers<readonly ProbeDelivery[]>();
  const deliveries: ProbeDelivery[] = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/queue-probe") {
      response.writeHead(404).end();
      return;
    }
    let bodyText = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      bodyText += chunk;
    });
    request.on("end", () => {
      try {
        const body: unknown = JSON.parse(bodyText);
        if (!isProbeDelivery(body) || body.eventId !== eventId) {
          response.writeHead(400).end();
          return;
        }
        deliveries.push(body);
        response.writeHead(202).end();
        if (deliveries.length >= 2) completion.resolve([...deliveries]);
      } catch {
        response.writeHead(400).end();
      }
    });
    request.on("error", () => {
      response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new TypeError("queue probe receiver did not bind a loopback port");
  }
  return {
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
    completion: completion.promise,
    origin: `http://127.0.0.1:${address.port}`,
  };
};

test(
  "WriteQueue delivers to the Effect automation consumer and preserves delayed per-message retry",
  Effect.gen(function* () {
    const deployed = yield* deploy(queueRuntimeStack, { stage: stageName });
    try {
      const producerUrl = deployed.producer.url;
      expect(typeof producerUrl).toBe("string");
      if (!producerUrl) throw new Error("expected local workerd producer URL");

      const eventId = "00000000-0000-4000-8000-00000000c001";
      const receiver = yield* Effect.promise(() => startProbeReceiver(eventId));
      try {
        const message = {
          aggregate_id: "00000000-0000-4000-8000-00000000c002",
          event_id: eventId,
          organization_id: "00000000-0000-4000-8000-00000000c003",
          payload: {
            asset_id: "00000000-0000-4000-8000-00000000c004",
            queue_probe: "retry",
            queue_probe_callback_url: `${receiver.origin}/queue-probe`,
          },
          topic: "asset.processing.requested",
          type: "outbox.event",
          version: 1,
        } as const;
        const accepted = yield* Effect.promise(() =>
          fetch(producerUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(message),
          }),
        );
        expect(accepted.status).toBe(202);

        const deliveries = yield* Effect.promise(() => receiver.completion);
        expect(deliveries.map((delivery) => delivery.outcome)).toEqual(["retry", "processed"]);
        const first = deliveries[0];
        const second = deliveries[1];
        expect(first).toBeDefined();
        expect(second).toBeDefined();
        if (!first || !second) throw new TypeError("missing queue probe deliveries");
        expect(second.receivedAt - first.receivedAt).toBeGreaterThanOrEqual(12_000);
      } finally {
        yield* Effect.promise(() => receiver.close());
      }
    } finally {
      yield* destroy(queueRuntimeStack, { stage: stageName });
    }
  }),
  { timeout: 80_000 },
);
