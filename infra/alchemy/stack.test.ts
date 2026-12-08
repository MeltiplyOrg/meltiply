import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";

import { defaultMeltiplyStackConfig, makeMeltiplyStack, meltiplyProviders } from "./stack";

process.env.MELTIPLY_AUTHENTICATED_DATABASE_URL =
  "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply";
process.env.MELTIPLY_SYSTEM_DATABASE_URL =
  "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply";

const { test, deploy, destroy } = Test.make({
  providers: meltiplyProviders,
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: "dev_openbot",
});

test(
  "deploys assets and Hyperdrive resources against in-memory state",
  Effect.gen(function* () {
    const output = yield* deploy(
      makeMeltiplyStack(inMemoryState(), defaultMeltiplyStackConfig, () => Effect.void),
      {
        stage: "dev_openbot",
      },
    );
    expect(output.stage).toBe("dev_openbot");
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
  }),
);

test(
  "in-memory dev deploy destroys cleanly and staging destroy exercises retained assets",
  Effect.gen(function* () {
    const verify = () => Effect.void;
    const devStack = makeMeltiplyStack(inMemoryState(), defaultMeltiplyStackConfig, verify);
    yield* deploy(devStack, { stage: "dev_openbot" });
    yield* destroy(devStack, { stage: "dev_openbot" });

    const stagingStack = makeMeltiplyStack(inMemoryState(), defaultMeltiplyStackConfig, verify);
    yield* deploy(stagingStack, { stage: "staging" });
    yield* destroy(stagingStack, { stage: "staging" });
  }),
);

test(
  "attachConsumers true attaches every workload worker consumer with exact settings",
  Effect.gen(function* () {
    const output = yield* deploy(
      makeMeltiplyStack(
        inMemoryState(),
        {
          ...defaultMeltiplyStackConfig,
          queues: { attachConsumers: true, deliveryPaused: true },
        },
        () => Effect.void,
      ),
      { stage: "dev_openbot" },
    );
    expect(output.queues).toHaveLength(12);
    for (const workload of output.queues) {
      expect(workload.workerConsumer?.type).toBe("worker");
      expect(workload.workerConsumer?.scriptName).toBe("meltiply-automation-dev_openbot");
      expect(workload.workerConsumer?.deadLetterQueue).toBe(workload.dlq.queueName);
      expect(workload.workerConsumer?.settings).toEqual(workload.settings);
    }
  }),
);
