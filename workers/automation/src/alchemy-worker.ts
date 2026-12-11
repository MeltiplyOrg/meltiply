import * as Cloudflare from "@alchemy.run/cloudflare";
import { Worker as HostWorker } from "@alchemy.run/cloudflare/Workers/Worker";
import type { WriteQueueClient } from "@alchemy.run/cloudflare/Queues/WriteQueue";
import type { HttpEffect } from "alchemy/Http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Context, Effect, Layer, Stream } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  configureJobLogging,
  QueuePublisher,
  type AssetWorkflowDispatcher,
  type PublishQueueResolver,
  type ReplyWorkflowDispatcher,
} from "./effect/index";
import type { AutomationEnv } from "./env";
import { automationError } from "./errors";
import { createMediaProcessorRuntime } from "./native-processor-runtime";
import { PROCESSOR_INACTIVITY_TIMEOUT_MS, type NativeProcessorJob } from "./native-processor";
import { assetWorkflowEffect } from "./asset-workflow";
import { replyWorkflowEffect } from "./reply-workflow";
import { createAutomationHandler, runDirectProgram, type AutomationDependencies } from "./handler";
import type { OutboxRelayResult } from "./outbox";
import {
  workloadLogicalId,
  workloadNames,
  workloadQueueName,
  workloadSettings,
  type WorkloadName,
} from "./queue-workloads";

const queueRef = (workload: WorkloadName) =>
  Cloudflare.Queues.Queue.ref(workloadLogicalId(workload, "Queue"));

const dlqRef = (workload: WorkloadName) =>
  Cloudflare.Queues.Queue.ref(workloadLogicalId(workload, "Dlq"));

const writeQueueClient = (
  clients: ReadonlyMap<WorkloadName, WriteQueueClient>,
  workload: WorkloadName,
) => {
  const client = clients.get(workload);
  if (!client) return Effect.die(new TypeError(`WriteQueue client is unavailable for ${workload}`));
  return Effect.succeed(client);
};

const writeQueuePublisherLive = (
  clients: ReadonlyMap<WorkloadName, WriteQueueClient>,
): Layer.Layer<QueuePublisher> =>
  Layer.succeed(QueuePublisher, {
    send: (workload, message, options) =>
      writeQueueClient(clients, workload).pipe(
        Effect.flatMap((client) => client.raw),
        Effect.provide(RuntimeContext.phantom),
        Effect.flatMap((queue) =>
          Effect.tryPromise({
            catch: automationError("queue send failed"),
            try: () =>
              options?.delaySeconds !== undefined && options.delaySeconds !== null
                ? queue.send(message, { delaySeconds: options.delaySeconds })
                : queue.send(message),
          }),
        ),
        Effect.map(() => undefined),
      ),
    sendBatch: (workload, messages) =>
      writeQueueClient(clients, workload).pipe(
        Effect.flatMap((client) => client.raw),
        Effect.provide(RuntimeContext.phantom),
        Effect.flatMap((queue) =>
          Effect.tryPromise({
            catch: automationError("queue send batch failed"),
            try: () =>
              queue.sendBatch(
                messages.map((entry) =>
                  entry.delaySeconds !== undefined && entry.delaySeconds !== null
                    ? { body: entry.body, delaySeconds: entry.delaySeconds }
                    : { body: entry.body },
                ),
              ),
          }),
        ),
        Effect.map(() => undefined),
      ),
  });

function assertAutomationEnv(env: object): asserts env is AutomationEnv {
  const candidate = env as { readonly ENVIRONMENT?: unknown; readonly VERSION?: unknown };
  if (typeof candidate.ENVIRONMENT !== "string" || typeof candidate.VERSION !== "string") {
    throw new TypeError("automation worker environment is missing ENVIRONMENT or VERSION");
  }
}

export const automationEnv = (env: object): AutomationEnv => {
  assertAutomationEnv(env);
  return env;
};

const alchemyQueueBatch = (
  workload: WorkloadName,
  environment: string,
  messages: readonly Message<unknown>[],
): MessageBatch<unknown> => ({
  ackAll: () => {
    for (const message of messages) message.ack();
  },
  messages: [...messages],
  metadata: { metrics: { backlogBytes: 0, backlogCount: messages.length } },
  queue: workloadQueueName(workload, environment),
  retryAll: (options?: QueueRetryOptions) => {
    for (const message of messages) message.retry(options);
  },
});

const consumeWorkloadQueue = (
  workload: WorkloadName,
  handler: ReturnType<typeof createAutomationHandler>,
) =>
  Effect.gen(function* () {
    const queue = yield* queueRef(workload);
    const dlq = yield* dlqRef(workload);
    const settings = workloadSettings(workload);
    yield* Cloudflare.Queues.consumeQueueMessages(
      queue,
      {
        batchSize: settings.batchSize,
        deadLetterQueue: dlq,
        maxConcurrency: settings.maxConcurrency,
        maxRetries: settings.maxRetries,
        maxWaitTime: settings.maxWaitTimeMs,
        retryDelay: `${settings.retryDelay} seconds`,
      },
      (messages) =>
        Effect.gen(function* () {
          const event = yield* Cloudflare.WorkerExecutionContext;
          const eventEnv = automationEnv(yield* event.env);
          const collected = Array.from(yield* Stream.runCollect(messages));
          const batch = alchemyQueueBatch(workload, eventEnv.ENVIRONMENT, collected);
          yield* Effect.tryPromise({
            catch: automationError("automation queue handler failed"),
            try: () =>
              Promise.resolve(handler.queue(batch, { ...eventEnv }, event.raw)).then(
                () => undefined,
              ),
          }).pipe(Effect.orDie);
        }),
    );
    return yield* Cloudflare.Queues.WriteQueue(queue);
  });

export type AutomationWorkerShape = {
  readonly fetch: HttpEffect<RuntimeContext>;
  readonly relayOutbox: () => Effect.Effect<OutboxRelayResult, never, RuntimeContext>;
  readonly requestCommentsSync: (
    organizationId: string,
    distributionId: string | null,
  ) => Effect.Effect<number, never, RuntimeContext>;
};

export class AutomationWorker extends Cloudflare.Worker<AutomationWorker, AutomationWorkerShape>()(
  "AutomationWorker",
) {}

const registerReplyWorkflow = Effect.gen(function* () {
  const host = yield* HostWorker;
  yield* host.export("ReplyWorkflow", {
    kind: "workflow",
    make: (env: object) =>
      Effect.succeed((() => replyWorkflowEffect(automationEnv(env))) as Cloudflare.WorkflowImpl<
        unknown,
        unknown,
        unknown
      >),
  });
});

const registerAssetWorkflow = Effect.gen(function* () {
  const host = yield* HostWorker;
  yield* host.export("AssetWorkflow", {
    kind: "workflow",
    make: (env: object) =>
      Effect.succeed((() => assetWorkflowEffect(automationEnv(env))) as Cloudflare.WorkflowImpl<
        unknown,
        unknown,
        unknown
      >),
  });
});

const registerMediaProcessorContainer = Effect.gen(function* () {
  const host = yield* HostWorker;
  yield* host.export("MediaProcessorContainer", {
    kind: "durableObject",
    constructor: Cloudflare.DurableObjectState.pipe(
      Effect.tap((state) => {
        const container = state.raw.container;
        if (!container?.running) return Effect.void;
        return Effect.promise(() =>
          container.setInactivityTimeout(PROCESSOR_INACTIVITY_TIMEOUT_MS),
        );
      }),
      Effect.map((state) => {
        const runtime = createMediaProcessorRuntime(state.raw);
        return Effect.succeed({
          process: (job: NativeProcessorJob) => Effect.promise(() => runtime.process(job)),
        });
      }),
    ),
    services: Context.empty(),
  });
});

export const automationWorkerImplementation = (dependencies: AutomationDependencies = {}) =>
  Effect.gen(function* () {
    const clients = new Map<WorkloadName, WriteQueueClient>();
    const queuePublisherLayer = () => writeQueuePublisherLive(clients);
    const handler = createAutomationHandler({ queuePublisherLayer, ...dependencies });
    for (const workload of workloadNames) {
      clients.set(workload, yield* consumeWorkloadQueue(workload, handler));
    }

    const eventAutomationEnv = Effect.fnUntraced(function* () {
      const event = yield* Cloudflare.WorkerExecutionContext;
      const env = automationEnv(yield* event.env);
      configureJobLogging(env);
      return { env, event };
    });

    yield* registerReplyWorkflow;
    yield* registerAssetWorkflow;
    yield* registerMediaProcessorContainer;

    const runScheduledFire = (controller: ScheduledController) =>
      Effect.gen(function* () {
        const { env, event } = yield* eventAutomationEnv();
        yield* Effect.tryPromise({
          catch: automationError("automation scheduled handler failed"),
          try: () =>
            Promise.resolve(handler.scheduled?.(controller, env, event.raw)).then(() => undefined),
        }).pipe(
          Effect.tapCause((cause) => Effect.logError("automation scheduled handler failed", cause)),
          Effect.orDie,
        );
      });
    yield* Cloudflare.Workers.cron("0 * * * *", runScheduledFire);
    yield* Cloudflare.Workers.cron("0 0 * * *", runScheduledFire);

    const runDirectMethod = <A, E>(
      run: (
        env: AutomationEnv,
      ) => Effect.Effect<
        A,
        E,
        QueuePublisher | PublishQueueResolver | ReplyWorkflowDispatcher | AssetWorkflowDispatcher
      >,
    ) =>
      Effect.gen(function* () {
        const { env } = yield* eventAutomationEnv();
        return yield* Effect.promise(() => runDirectProgram(env, run(env), queuePublisherLayer));
      });

    return {
      fetch: Effect.gen(function* () {
        const { env } = yield* eventAutomationEnv();
        return yield* HttpServerResponse.json({
          environment: env.ENVIRONMENT,
          service: "automation",
          status: "ok",
          version: env.VERSION,
        });
      }),
      relayOutbox: () =>
        runDirectMethod((env) =>
          Effect.flatMap(
            Effect.tryPromise({
              catch: automationError("outbox module failed to load"),
              try: () => import("./outbox"),
            }),
            (module) => module.relayOutbox(env, 50),
          ),
        ),
      requestCommentsSync: (organizationId: string, distributionId: string | null) =>
        runDirectMethod((env) =>
          Effect.flatMap(
            Effect.tryPromise({
              catch: automationError("provider-sync module failed to load"),
              try: () => import("./provider-sync"),
            }),
            (module) =>
              module.requestOnDemandCommentsSync(env, {
                distributionId,
                organizationId,
              }),
          ),
        ),
    };
  });
