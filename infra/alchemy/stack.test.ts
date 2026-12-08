import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";

import { automationWorkerName, defaultAutomationWorkerConfig } from "./automation-worker";
import { cloudflareDnsNamePattern } from "./dns-stage";
import { defaultMeltiplyStackConfig, makeMeltiplyStack, meltiplyProviders } from "./stack";
import { parseStageName } from "./stages";

process.env.MELTIPLY_AUTHENTICATED_DATABASE_URL =
  "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply";
process.env.MELTIPLY_SYSTEM_DATABASE_URL =
  "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply";

const makeHarness = (stage: string) =>
  Test.make({
    providers: meltiplyProviders,
    state: inMemoryState(),
    dev: true,
    sidecar: false,
    stage,
  });

const testStackConfig = {
  ...defaultMeltiplyStackConfig,
  automation: { ...defaultAutomationWorkerConfig, localDevMode: "external" as const },
};

const devHarness = makeHarness("dev_openbot");
const stagingHarness = makeHarness("staging");
const attachHarness = makeHarness("dev_openbot");

devHarness.test(
  "deploys assets, Hyperdrive, queues, and StateWorker on a dev stage and destroys cleanly",
  Effect.gen(function* () {
    const stack = makeMeltiplyStack(inMemoryState(), testStackConfig, () => Effect.void);
    const output = yield* devHarness.deploy(stack, { stage: "dev_openbot" });
    try {
      expect(output.stage).toBe("dev_openbot");
      expect(output.stateWorker.workerName).toBe("meltiply-state-dev_openbot");
      const expectedAutomationWorker = automationWorkerName(parseStageName("dev_openbot"));
      expect(output.automationWorker.workerName).toBe(expectedAutomationWorker);
      expect(output.automationWorker.workerName).toMatch(cloudflareDnsNamePattern);
      expect(output.automationWorker.crons).toEqual(["0 * * * *", "0 0 * * *"]);
      expect(output.hyperdrive.authenticated.caching.disabled).toBe(true);
      expect(output.hyperdrive.system.caching.disabled).toBe(true);
      expect(output.hyperdrive.authenticated.originConnectionLimit).toBe(20);
      expect(output.hyperdrive.system.originConnectionLimit).toBe(20);
      expect(output.hyperdrive.authenticated.dev?.host).toBe("127.0.0.1");
      expect(output.hyperdrive.system.dev?.host).toBe("127.0.0.1");
      expect(output.hyperdrive.authenticated.dev?.sslmode).toBe("disable");
      expect(JSON.stringify(output)).not.toContain("test-secret-password");
      expect(output.queues).toHaveLength(12);
      for (const workload of output.queues) {
        expect(workload.queue.queueName).toBe(`meltiply-${workload.workload}-dev_openbot`);
        expect(workload.queue.deliveryDelay).toBe(0);
        expect(workload.queue.deliveryPaused).toBe(true);
        expect(workload.queue.messageRetentionPeriod).toBe(1209600);
        expect(workload.dlq.queueName).toBe(`meltiply-${workload.workload}-dev_openbot-dlq`);
        expect(workload.dlq.deliveryPaused).toBe(false);
        expect(workload.dlqPullConsumer.type).toBe("http_pull");
        expect(workload.dlqPullConsumer.settings).toEqual({
          batchSize: 100,
          retryDelay: 60,
          visibilityTimeoutMs: 300000,
        });
        expect(workload.workerConsumer).toBeUndefined();
      }
    } finally {
      yield* devHarness.destroy(stack, { stage: "dev_openbot" });
    }
  }),
  { timeout: 30_000 },
);

stagingHarness.test(
  "staging deploy uses managed names and staging destroy exercises retained assets and queues",
  Effect.gen(function* () {
    const stack = makeMeltiplyStack(inMemoryState(), testStackConfig, () => Effect.void);
    const output = yield* stagingHarness.deploy(stack, { stage: "staging" });
    try {
      expect(output.stage).toBe("staging");
      expect(output.stateWorker.workerName).toBe("meltiply-state");
      expect(output.automationWorker.workerName).toBe("meltiply-automation");
    } finally {
      yield* stagingHarness.destroy(stack, { stage: "staging" });
    }
  }),
  { timeout: 30_000 },
);

attachHarness.test(
  "attachConsumers true attaches every workload worker consumer with exact settings",
  Effect.gen(function* () {
    const stack = makeMeltiplyStack(
      inMemoryState(),
      {
        ...testStackConfig,
        queues: { attachConsumers: true, deliveryPaused: true },
      },
      () => Effect.void,
    );
    const output = yield* attachHarness.deploy(stack, { stage: "dev_openbot" });
    try {
      expect(output.queues).toHaveLength(12);
      const expectedAutomationWorker = automationWorkerName(parseStageName("dev_openbot"));
      for (const workload of output.queues) {
        expect(workload.workerConsumer?.type).toBe("worker");
        expect(workload.workerConsumer?.scriptName).toBe(expectedAutomationWorker);
        expect(workload.workerConsumer?.scriptName).toBe(output.automationWorker.workerName);
        expect(workload.workerConsumer?.deadLetterQueue).toBe(workload.dlq.queueName);
        expect(workload.workerConsumer?.settings).toEqual(workload.settings);
      }
    } finally {
      yield* attachHarness.destroy(stack, { stage: "dev_openbot" });
    }
  }),
  { timeout: 30_000 },
);
