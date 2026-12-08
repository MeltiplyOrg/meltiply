import { expect, test } from "bun:test";
import type * as queues from "@distilled.cloud/cloudflare/queues";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { noopSession } from "alchemy/Report";

import {
  QueueConsumerApi,
  createQueueConsumerProviderService,
  queueConsumerProviderService,
  type QueueConsumerAttributes,
  type QueueConsumerProps,
} from "./queue-consumer";

const accountId = "0123456789abcdef0123456789abcdef";
const queueId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const workerProps: QueueConsumerProps = {
  queueId,
  type: "worker",
  scriptName: "meltiply-automation-dev_openbot",
  deadLetterQueue: "meltiply-analytics-dev_openbot-dlq",
  settings: {
    batchSize: 10,
    maxConcurrency: 3,
    maxRetries: 3,
    maxWaitTimeMs: 5000,
    retryDelay: 5,
    visibilityTimeoutMs: 120000,
  },
};

const pullProps: QueueConsumerProps = {
  queueId,
  type: "http_pull",
  settings: { batchSize: 100, retryDelay: 60, visibilityTimeoutMs: 300000 },
};

const workerResult = (consumerId = "consumer-1"): queues.ConsumersCreateResultWorker => ({
  consumerId,
  type: "worker",
  scriptName: workerProps.scriptName,
  deadLetterQueue: workerProps.deadLetterQueue,
  settings: workerProps.settings,
});

const pullResult = (consumerId = "pull-1"): queues.ConsumersCreateResultHTTPPull => ({
  consumerId,
  type: "http_pull",
  settings: pullProps.settings,
});

const api = (
  overrides: Partial<typeof QueueConsumerApi.Service> = {},
): typeof QueueConsumerApi.Service => ({
  create: () => Effect.succeed(workerResult()),
  update: () => Effect.succeed(workerResult()),
  get: () => Effect.succeed(workerResult()),
  remove: () => Effect.succeed({}),
  list: () => Effect.succeed([]),
  ...overrides,
});

const credentials = Effect.succeed({
  type: "apiToken" as const,
  apiToken: Redacted.make("test-token"),
  accountId,
  source: { type: "env" as const },
});

const run = <A, E>(
  effect: Effect.Effect<A, E, QueueConsumerApi | CloudflareEnvironment>,
  fakeApi = api(),
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(QueueConsumerApi, fakeApi),
      Effect.provideService(CloudflareEnvironment, credentials),
    ),
  );

const base = {
  id: "Consumer",
  fqn: "meltiply.dev_openbot.Consumer",
  instanceId: "instance",
};

const lifecycle = {
  ...base,
  session: noopSession,
  bindings: [],
};

const first = <A>(items: readonly A[]) => {
  const value = items[0];
  if (value === undefined) throw new Error("expected a recorded API call");
  return value;
};

const attributesFor = (props: QueueConsumerProps, consumerId: string): QueueConsumerAttributes => ({
  consumerId,
  queueId: props.queueId,
  accountId,
  type: props.type,
  scriptName: props.scriptName,
  deadLetterQueue: props.deadLetterQueue,
  settings: props.settings,
});

test("worker consumer reconcile creates then updates with dead-letter and visibility settings", async () => {
  const calls: string[] = [];
  const updates: queues.UpdateConsumerRequest[] = [];
  const fake = api({
    create: (input) => {
      calls.push(`create:${input.type}:${input.scriptName ?? ""}`);
      return Effect.succeed(workerResult("worker-created"));
    },
    update: (input) => {
      updates.push(input);
      return Effect.succeed(workerResult(input.consumerId));
    },
  });
  const output = await run(
    queueConsumerProviderService.reconcile({
      ...lifecycle,
      news: workerProps,
      olds: undefined,
      output: undefined,
    }),
    fake,
  );
  expect(calls).toEqual(["create:worker:meltiply-automation-dev_openbot"]);
  expect(updates).toHaveLength(1);
  expect(first(updates).deadLetterQueue).toBe(workerProps.deadLetterQueue);
  expect(first(updates).settings).toEqual(workerProps.settings);
  expect(output).toEqual(attributesFor(workerProps, "worker-created"));
});

test("http_pull consumer reconcile sends exact pull settings without worker fields", async () => {
  const creates: queues.CreateConsumerRequest[] = [];
  const updates: queues.UpdateConsumerRequest[] = [];
  const fake = api({
    create: (input) => {
      creates.push(input);
      return Effect.succeed(pullResult());
    },
    update: (input) => {
      updates.push(input);
      return Effect.succeed(pullResult(input.consumerId));
    },
  });
  const output = await run(
    queueConsumerProviderService.reconcile({
      ...lifecycle,
      news: pullProps,
      olds: undefined,
      output: undefined,
    }),
    fake,
  );
  expect(first(creates).type).toBe("http_pull");
  expect(first(creates).scriptName).toBeUndefined();
  expect(first(creates).deadLetterQueue).toBeUndefined();
  expect(first(updates).settings).toEqual(pullProps.settings);
  expect(output).toEqual(attributesFor(pullProps, "pull-1"));
});

test("read adopts an existing matching worker consumer without replacement", async () => {
  const fake = api({ list: () => Effect.succeed([workerResult("existing-worker")]) });
  const adopted = await run(
    queueConsumerProviderService.read({ ...base, olds: workerProps, output: undefined }),
    fake,
  );
  expect(adopted).toEqual(attributesFor(workerProps, "existing-worker"));

  const diff = await run(
    queueConsumerProviderService.diff({
      ...base,
      olds: workerProps,
      news: workerProps,
      oldBindings: [],
      newBindings: [],
      output: attributesFor(workerProps, "existing-worker"),
    }),
    fake,
  );
  expect(diff).toEqual({ action: "noop" });
});

test("consumer conflict falls back to the matching consumer and conflicting scripts fail", async () => {
  const updates: string[] = [];
  const conflict = { _tag: "ConsumerAlreadyExists", message: "already exists" };
  const matching = api({
    create: () => Effect.fail(conflict),
    list: () => Effect.succeed([workerResult("adopted-conflict")]),
    update: (input) => {
      updates.push(input.consumerId);
      return Effect.succeed(workerResult(input.consumerId));
    },
  });
  const output = await run(
    queueConsumerProviderService.reconcile({
      ...lifecycle,
      news: workerProps,
      olds: undefined,
      output: undefined,
    }),
    matching,
  );
  expect(updates).toEqual(["adopted-conflict"]);
  expect(output.consumerId).toBe("adopted-conflict");

  const conflicting = api({
    create: () => Effect.fail(conflict),
    list: () => Effect.succeed([{ ...workerResult("foreign"), scriptName: "another-worker" }]),
  });
  const exit = await Effect.runPromise(
    queueConsumerProviderService
      .reconcile({ ...lifecycle, news: workerProps, olds: undefined, output: undefined })
      .pipe(
        Effect.exit,
        Effect.provideService(QueueConsumerApi, conflicting),
        Effect.provideService(CloudflareEnvironment, credentials),
      ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
});

test("delete is idempotent when Cloudflare reports the consumer missing", async () => {
  const missing = { _tag: "ConsumerNotFound", message: "missing" };
  let getCalls = 0;
  const fake = api({
    remove: () => Effect.fail(missing),
    get: () => {
      getCalls += 1;
      return Effect.succeed(workerResult());
    },
  });
  const result = await run(
    queueConsumerProviderService.delete({
      ...lifecycle,
      olds: workerProps,
      output: attributesFor(workerProps, "deleted-worker"),
    }),
    fake,
  );
  expect(result).toBeUndefined();
  expect(getCalls).toBe(0);
});

test("delete polls getConsumer until detachment propagates", async () => {
  const fastProvider = createQueueConsumerProviderService({
    readinessSchedule: Schedule.recurs(3),
    detachSchedule: Schedule.recurs(3),
  });
  let getCalls = 0;
  let removeCalls = 0;
  const fake = api({
    remove: () => {
      removeCalls += 1;
      return Effect.succeed({});
    },
    get: () => {
      getCalls += 1;
      return getCalls < 3
        ? Effect.succeed(workerResult("detaching-worker"))
        : Effect.fail({ _tag: "ConsumerNotFound", message: "detached" });
    },
  });
  await run(
    fastProvider.delete({
      ...lifecycle,
      olds: workerProps,
      output: attributesFor(workerProps, "detaching-worker"),
    }),
    fake,
  );
  expect(removeCalls).toBe(1);
  expect(getCalls).toBe(3);
});

test("worker script rename detaches the old consumer and recreates for the new script", async () => {
  const fastProvider = createQueueConsumerProviderService({
    readinessSchedule: Schedule.recurs(3),
    detachSchedule: Schedule.recurs(3),
  });
  const renamedProps: QueueConsumerProps = {
    ...workerProps,
    scriptName: "meltiply-automation-v2-dev_openbot",
  };
  const events: string[] = [];
  let detached = false;
  let detachPolls = 0;
  const fake = api({
    get: (input) => {
      events.push(`get:${input.consumerId}`);
      if (!detached) return Effect.succeed(workerResult(input.consumerId));
      detachPolls += 1;
      return detachPolls < 2
        ? Effect.succeed(workerResult(input.consumerId))
        : Effect.fail({ _tag: "ConsumerNotFound", message: "detached" });
    },
    remove: (input) => {
      events.push(`remove:${input.consumerId}`);
      detached = true;
      return Effect.succeed({});
    },
    create: (input) => {
      events.push(`create:${input.scriptName ?? ""}`);
      return Effect.succeed({
        ...workerResult("worker-recreated"),
        scriptName: input.scriptName,
      });
    },
    update: (input) => {
      events.push(`update:${input.consumerId}:${input.scriptName ?? ""}`);
      return Effect.succeed({
        ...workerResult(input.consumerId),
        scriptName: input.scriptName,
      });
    },
  });
  const output = await run(
    fastProvider.reconcile({
      ...lifecycle,
      olds: workerProps,
      news: renamedProps,
      output: attributesFor(workerProps, "worker-old"),
    }),
    fake,
  );
  expect(events).toEqual([
    "get:worker-old",
    "remove:worker-old",
    "get:worker-old",
    "get:worker-old",
    "create:meltiply-automation-v2-dev_openbot",
    "update:worker-recreated:meltiply-automation-v2-dev_openbot",
  ]);
  expect(output.consumerId).toBe("worker-recreated");
  expect(output.scriptName).toBe("meltiply-automation-v2-dev_openbot");
});

test("reconcile retries transient QueueNotFound and QueueHandlerMissing without retrying fatal errors", async () => {
  const fastProvider = createQueueConsumerProviderService({
    readinessSchedule: Schedule.recurs(3),
    detachSchedule: Schedule.recurs(3),
  });
  let createAttempts = 0;
  let updateAttempts = 0;
  const transient = api({
    create: () => {
      createAttempts += 1;
      if (createAttempts === 1) {
        return Effect.fail({ _tag: "QueueNotFound", message: "queue propagating" });
      }
      if (createAttempts === 2) {
        return Effect.fail({ _tag: "QueueHandlerMissing", message: "handler propagating" });
      }
      return Effect.succeed(workerResult("worker-ready"));
    },
    update: (input) => {
      updateAttempts += 1;
      if (updateAttempts === 1) {
        return Effect.fail({ _tag: "QueueHandlerMissing", message: "handler propagating" });
      }
      return Effect.succeed(workerResult(input.consumerId));
    },
  });
  const output = await run(
    fastProvider.reconcile({
      ...lifecycle,
      news: workerProps,
      olds: undefined,
      output: undefined,
    }),
    transient,
  );
  expect(createAttempts).toBe(3);
  expect(updateAttempts).toBe(2);
  expect(output.consumerId).toBe("worker-ready");

  let fatalAttempts = 0;
  const fatal = api({
    create: () => {
      fatalAttempts += 1;
      return Effect.fail({ _tag: "Unauthorized", message: "bad token" });
    },
  });
  const exit = await Effect.runPromise(
    fastProvider
      .reconcile({ ...lifecycle, news: workerProps, olds: undefined, output: undefined })
      .pipe(
        Effect.exit,
        Effect.provideService(QueueConsumerApi, fatal),
        Effect.provideService(CloudflareEnvironment, credentials),
      ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  expect(fatalAttempts).toBe(1);
});

test("diff updates changed settings and replaces queue or consumer type changes", async () => {
  const output = attributesFor(workerProps, "worker-created");
  const diffInput = {
    ...base,
    olds: workerProps,
    oldBindings: [],
    newBindings: [],
    output,
  };
  const updated = await run(
    queueConsumerProviderService.diff({
      ...diffInput,
      news: {
        ...workerProps,
        settings: { ...workerProps.settings, batchSize: 20 },
      },
    }),
  );
  expect(updated).toEqual({ action: "update" });
  const replaced = await run(
    queueConsumerProviderService.diff({
      ...diffInput,
      news: { queueId, type: "http_pull", settings: pullProps.settings },
    }),
  );
  expect(replaced).toEqual({ action: "replace", deleteFirst: true });
});
