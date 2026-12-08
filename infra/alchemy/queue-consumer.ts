import * as queues from "@distilled.cloud/cloudflare/queues";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { isResolved } from "alchemy/Diff";
import * as ProviderLayer from "alchemy/Local/ProviderLayer";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";

type QueueConsumerSettings = {
  readonly batchSize?: number;
  readonly maxConcurrency?: number;
  readonly maxRetries?: number;
  readonly maxWaitTimeMs?: number;
  readonly retryDelay?: number;
  readonly visibilityTimeoutMs?: number;
};

export type QueueConsumerProps = {
  readonly queueId: string;
  readonly type: "worker" | "http_pull";
  readonly scriptName?: string;
  readonly deadLetterQueue?: string;
  readonly settings?: QueueConsumerSettings;
};

export type QueueConsumerAttributes = {
  readonly consumerId: string;
  readonly queueId: string;
  readonly accountId: string;
  readonly type: "worker" | "http_pull";
  readonly scriptName?: string;
  readonly deadLetterQueue?: string;
  readonly settings?: QueueConsumerSettings;
};

export type QueueConsumer = Resource<
  "Meltiply.Queues.Consumer",
  QueueConsumerProps,
  QueueConsumerAttributes
>;

export const QueueConsumer = Resource<QueueConsumer>("Meltiply.Queues.Consumer");

type ApiEffect<A> = Effect.Effect<A, Provider.ProviderError>;

export class QueueConsumerApi extends Context.Service<
  QueueConsumerApi,
  {
    readonly create: (
      input: queues.CreateConsumerRequest,
    ) => ApiEffect<queues.CreateConsumerResponse>;
    readonly update: (
      input: queues.UpdateConsumerRequest,
    ) => ApiEffect<queues.UpdateConsumerResponse>;
    readonly get: (input: queues.GetConsumerRequest) => ApiEffect<queues.GetConsumerResponse>;
    readonly remove: (
      input: queues.DeleteConsumerRequest,
    ) => ApiEffect<queues.DeleteConsumerResponse>;
    readonly list: (
      input: queues.ListConsumersRequest,
    ) => ApiEffect<readonly queues.ConsumersListResultItem[]>;
  }
>()("Meltiply.QueueConsumerApi") {}

const QueueConsumerApiLive = Layer.effect(
  QueueConsumerApi,
  Effect.gen(function* () {
    const context = yield* Effect.context<queues.CloudflareOpContext>();
    return {
      create: (input) => queues.createConsumer(input).pipe(Effect.provideContext(context)),
      update: (input) => queues.updateConsumer(input).pipe(Effect.provideContext(context)),
      get: (input) => queues.getConsumer(input).pipe(Effect.provideContext(context)),
      remove: (input) => queues.deleteConsumer(input).pipe(Effect.provideContext(context)),
      list: (input) =>
        queues.listConsumers.items(input).pipe(
          Stream.runCollect,
          Effect.map((chunk) => Array.from(chunk)),
          Effect.provideContext(context),
        ),
    };
  }),
);

type ObservedConsumer = {
  readonly consumerId?: string | null;
  readonly type?: string | null;
  readonly scriptName?: string | null;
  readonly deadLetterQueue?: string | null;
  readonly settings?: {
    readonly batchSize?: number | null;
    readonly maxConcurrency?: number | null;
    readonly maxRetries?: number | null;
    readonly maxWaitTimeMs?: number | null;
    readonly retryDelay?: number | null;
    readonly visibilityTimeoutMs?: number | null;
  } | null;
};

const localConsumer = (news: QueueConsumerProps, output?: QueueConsumerAttributes) => ({
  consumerId: output?.consumerId ?? `dev:${news.type}:${news.queueId}`,
  queueId: news.queueId,
  accountId: output?.accountId ?? "dev-account",
  type: news.type,
  scriptName: news.scriptName,
  deadLetterQueue: news.deadLetterQueue,
  settings: news.settings,
});

const settingsOf = (settings: ObservedConsumer["settings"]) =>
  settings === null || settings === undefined
    ? undefined
    : {
        batchSize: settings.batchSize ?? undefined,
        maxConcurrency: settings.maxConcurrency ?? undefined,
        maxRetries: settings.maxRetries ?? undefined,
        maxWaitTimeMs: settings.maxWaitTimeMs ?? undefined,
        retryDelay: settings.retryDelay ?? undefined,
        visibilityTimeoutMs: settings.visibilityTimeoutMs ?? undefined,
      };

const attributesOf = (
  consumer: ObservedConsumer,
  queueId: string,
  accountId: string,
): QueueConsumerAttributes | undefined => {
  if (!consumer.consumerId || (consumer.type !== "worker" && consumer.type !== "http_pull")) {
    return undefined;
  }
  return {
    consumerId: consumer.consumerId,
    queueId,
    accountId,
    type: consumer.type,
    scriptName: consumer.scriptName ?? undefined,
    deadLetterQueue: consumer.deadLetterQueue ?? undefined,
    settings: settingsOf(consumer.settings),
  };
};

const validateProps = (props: QueueConsumerProps) => {
  if (props.type === "worker" && !props.scriptName) {
    throw new TypeError("worker queue consumers require scriptName");
  }
  if (props.type === "http_pull" && (props.scriptName || props.deadLetterQueue)) {
    throw new TypeError("http_pull queue consumers cannot have scriptName or deadLetterQueue");
  }
};

const findConsumers = (api: typeof QueueConsumerApi.Service, accountId: string, queueId: string) =>
  api
    .list({ accountId, queueId })
    .pipe(
      Effect.catchTag("QueueNotFound", () =>
        Effect.succeed([] as queues.ConsumersListResultItem[]),
      ),
    );

const matchingConsumer = (consumers: readonly ObservedConsumer[], props: QueueConsumerProps) =>
  consumers.find(
    (consumer) =>
      consumer.type === props.type &&
      (props.type === "http_pull" || consumer.scriptName === props.scriptName),
  );

const createRequestFor = (
  props: QueueConsumerProps,
  accountId: string,
): queues.CreateConsumerRequest => ({
  accountId,
  queueId: props.queueId,
  scriptName: props.type === "worker" ? props.scriptName : undefined,
  type: props.type,
  deadLetterQueue: props.type === "worker" ? props.deadLetterQueue : undefined,
  settings: props.settings,
});

const updateRequestFor = (
  props: QueueConsumerProps,
  accountId: string,
  consumerId: string,
): queues.UpdateConsumerRequest => ({
  ...createRequestFor(props, accountId),
  consumerId,
});

const errorTag = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string"
    ? error._tag
    : undefined;

const isCreatePropagationError = (error: Provider.ProviderError) => {
  const tag = errorTag(error);
  return tag === "QueueNotFound" || tag === "QueueHandlerMissing";
};

const isUpdatePropagationError = (error: Provider.ProviderError) =>
  errorTag(error) === "QueueHandlerMissing";

const defaultReadinessSchedule = Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(30)]);
const defaultDetachSchedule = Schedule.max([Schedule.spaced("1 second"), Schedule.recurs(30)]);

const detachConsumer = Effect.fn(function* (
  api: typeof QueueConsumerApi.Service,
  accountId: string,
  queueId: string,
  consumerId: string,
  detachSchedule: Schedule.Schedule<unknown>,
) {
  const deleted = yield* api.remove({ accountId, queueId, consumerId }).pipe(
    Effect.as(true),
    Effect.catchTag(["ConsumerNotFound", "QueueNotFound"], () => Effect.succeed(false)),
  );
  if (!deleted) return;
  yield* Effect.suspend(() => api.get({ accountId, queueId, consumerId })).pipe(
    Effect.flatMap(() => Effect.fail("still-attached" as const)),
    Effect.catchTag(["ConsumerNotFound", "QueueNotFound"], () => Effect.void),
    Effect.retry({
      while: (error) => error === "still-attached",
      schedule: detachSchedule,
    }),
    Effect.ignore,
  );
});

const needsRecreate = (
  news: QueueConsumerProps,
  observed: ObservedConsumer,
  output?: QueueConsumerAttributes,
) =>
  (observed.type !== undefined && observed.type !== null && observed.type !== news.type) ||
  (news.type === "worker" &&
    ((observed.scriptName !== undefined &&
      observed.scriptName !== null &&
      observed.scriptName !== news.scriptName) ||
      (output?.scriptName !== undefined && output.scriptName !== news.scriptName)));

type Service = Provider.ProviderService<QueueConsumer>;
const stableAttributes: Extract<keyof QueueConsumerAttributes, string>[] = ["accountId"];
type DiffInput = Parameters<NonNullable<Service["diff"]>>[0];
type ReadInput = Parameters<NonNullable<Service["read"]>>[0];
type ReconcileInput = Parameters<Service["reconcile"]>[0];
type DeleteInput = Parameters<Service["delete"]>[0];

export type QueueConsumerScheduleOptions = {
  readonly readinessSchedule?: Schedule.Schedule<unknown>;
  readonly detachSchedule?: Schedule.Schedule<unknown>;
};

export const createQueueConsumerProviderService = (options: QueueConsumerScheduleOptions = {}) => {
  const readinessSchedule = options.readinessSchedule ?? defaultReadinessSchedule;
  const detachSchedule = options.detachSchedule ?? defaultDetachSchedule;

  const ensureConsumerId = Effect.fn(function* (
    api: typeof QueueConsumerApi.Service,
    accountId: string,
    news: QueueConsumerProps,
    output: QueueConsumerAttributes | undefined,
  ) {
    if (output?.consumerId && !output.consumerId.startsWith("dev:")) {
      const observed = yield* api
        .get({ accountId, queueId: news.queueId, consumerId: output.consumerId })
        .pipe(Effect.catchTag(["ConsumerNotFound", "QueueNotFound"], () => Effect.undefined));
      if (observed?.consumerId) {
        if (!needsRecreate(news, observed, output)) {
          return observed.consumerId;
        }
        yield* detachConsumer(api, accountId, news.queueId, observed.consumerId, detachSchedule);
      }
    }

    const created = yield* Effect.suspend(() => api.create(createRequestFor(news, accountId))).pipe(
      Effect.retry({
        while: isCreatePropagationError,
        schedule: readinessSchedule,
      }),
      Effect.catchTag("ConsumerAlreadyExists", () => Effect.undefined),
    );
    if (created?.consumerId) return created.consumerId;

    const consumers = yield* findConsumers(api, accountId, news.queueId);
    const match = matchingConsumer(consumers, news);
    if (!match?.consumerId) {
      return yield* Effect.die(
        new Error(`queue ${news.queueId} already has a conflicting consumer`),
      );
    }
    return match.consumerId;
  });

  return {
    stables: stableAttributes,
    diff: ({ olds, news, output }: DiffInput) =>
      Effect.sync(() => {
        if (!isResolved(news)) return undefined;
        validateProps(news);
        if (!output) return undefined;
        if (
          output.queueId !== news.queueId ||
          output.type !== news.type ||
          (olds && (olds.queueId !== news.queueId || olds.type !== news.type))
        ) {
          return { action: "replace", deleteFirst: true } as const;
        }
        if (
          (olds &&
            (olds.scriptName !== news.scriptName ||
              olds.deadLetterQueue !== news.deadLetterQueue ||
              JSON.stringify(olds.settings ?? {}) !== JSON.stringify(news.settings ?? {}))) ||
          (news.type === "worker" &&
            output.scriptName !== undefined &&
            output.scriptName !== news.scriptName)
        ) {
          return { action: "update" } as const;
        }
        return { action: "noop" } as const;
      }),
    read: Effect.fn(function* ({ output, olds }: ReadInput) {
      if (output?.queueId.startsWith("dev:")) return output;
      const { accountId } = yield* yield* CloudflareEnvironment;
      if (output?.consumerId && !output.consumerId.startsWith("dev:")) {
        const api = yield* QueueConsumerApi;
        const observed = yield* api
          .get({ accountId, queueId: output.queueId, consumerId: output.consumerId })
          .pipe(Effect.catchTag(["ConsumerNotFound", "QueueNotFound"], () => Effect.undefined));
        return observed ? attributesOf(observed, output.queueId, accountId) : undefined;
      }
      if (!olds) return undefined;
      validateProps(olds);
      const api = yield* QueueConsumerApi;
      const consumers = yield* findConsumers(api, accountId, olds.queueId);
      const match = matchingConsumer(consumers, olds);
      return match ? attributesOf(match, olds.queueId, accountId) : undefined;
    }),
    reconcile: Effect.fn(function* ({ news, output }: ReconcileInput) {
      validateProps(news);
      if (news.queueId.startsWith("dev:")) return localConsumer(news, output);
      const { accountId } = yield* yield* CloudflareEnvironment;
      const api = yield* QueueConsumerApi;
      const consumerId = yield* ensureConsumerId(api, accountId, news, output);
      const updated = yield* Effect.suspend(() =>
        api.update(updateRequestFor(news, accountId, consumerId)),
      ).pipe(
        Effect.retry({
          while: isUpdatePropagationError,
          schedule: readinessSchedule,
        }),
      );
      const attributes = attributesOf(updated, news.queueId, accountId);
      if (!attributes) return yield* Effect.die(new Error("Cloudflare returned no queue consumer"));
      if (news.type === "worker" && attributes.scriptName !== news.scriptName) {
        return yield* Effect.die(
          new Error(
            `queue ${news.queueId} consumer ${consumerId} remained bound to ${attributes.scriptName ?? "unknown"} instead of ${news.scriptName}`,
          ),
        );
      }
      return attributes;
    }),
    delete: Effect.fn(function* ({ output }: DeleteInput) {
      if (output.queueId.startsWith("dev:") || output.consumerId.startsWith("dev:")) return;
      const api = yield* QueueConsumerApi;
      yield* detachConsumer(
        api,
        output.accountId,
        output.queueId,
        output.consumerId,
        detachSchedule,
      );
    }),
  };
};

export const queueConsumerProviderService = createQueueConsumerProviderService();

const localQueueConsumerProviderService = {
  stables: stableAttributes,
  diff: queueConsumerProviderService.diff,
  read: ({ output }: ReadInput) => Effect.succeed(output),
  reconcile: ({ news, output }: ReconcileInput) =>
    Effect.sync(() => {
      validateProps(news);
      return localConsumer(news, output);
    }),
  delete: () => Effect.void,
};

export const QueueConsumerProvider = ProviderLayer.dual(QueueConsumer, {
  local: () => Provider.succeed(QueueConsumer, localQueueConsumerProviderService),
  live: () =>
    Provider.succeed(QueueConsumer, queueConsumerProviderService).pipe(
      Layer.provide(QueueConsumerApiLive),
    ),
});
