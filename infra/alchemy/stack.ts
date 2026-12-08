import * as Alchemy from "alchemy";
import type { State } from "alchemy/State";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  hyperdriveConnectionResources,
  readHyperdriveUrls,
  verifyDatabaseRoles,
  HyperdriveRoleVerificationError,
  type HyperdriveUrls,
} from "./hyperdrive";
import { QueueConsumerProvider } from "./queue-consumer";
import { defaultQueueTopologyConfig, queueResources, type QueueTopologyConfig } from "./queues";
import { parseStageName, assertValidStageName } from "./stages";
import { stateWorkerResource } from "./state-worker";
import { defaultStorageConfig, assetsBucketResource, type StorageConfig } from "./storage";

export type MeltiplyStackConfig = {
  readonly storage: StorageConfig;
  readonly queues: QueueTopologyConfig;
};

export const defaultMeltiplyStackConfig = {
  storage: defaultStorageConfig,
  queues: defaultQueueTopologyConfig,
} satisfies MeltiplyStackConfig;

type VerifyDatabaseRoles = (
  urls: HyperdriveUrls,
  dev?: boolean,
) => Effect.Effect<void, HyperdriveRoleVerificationError, never>;

const foundation = (config: MeltiplyStackConfig, verifyRoles: VerifyDatabaseRoles) =>
  Effect.gen(function* () {
    const stageName = yield* Alchemy.Stage;
    assertValidStageName(stageName);
    const stage = parseStageName(stageName);
    const urls = yield* readHyperdriveUrls;
    const context = yield* Effect.serviceOption(Alchemy.AlchemyContext);
    const dev = Option.isSome(context) && context.value.dev;
    yield* Effect.orDie(verifyRoles(urls, dev));
    const assets = yield* assetsBucketResource(stage, config.storage);
    const hyperdrive = yield* hyperdriveConnectionResources(stage, urls);
    const queues = yield* queueResources(stage, config.queues);
    const stateWorker = yield* stateWorkerResource(stage);
    return { stage: stageName, assets, hyperdrive, queues, stateWorker };
  });

export const meltiplyProviders = QueueConsumerProvider.pipe(
  Layer.provideMerge(Cloudflare.providers()),
);

export const makeMeltiplyStack = <Requirements extends Alchemy.StackServices>(
  state: Layer.Layer<State, never, Requirements>,
  config: MeltiplyStackConfig,
  verifyRoles: VerifyDatabaseRoles = verifyDatabaseRoles,
) =>
  Alchemy.Stack(
    "meltiply",
    {
      providers: meltiplyProviders,
      state,
    },
    foundation(config, verifyRoles),
  );

export const meltiplyStack = makeMeltiplyStack(Cloudflare.state(), defaultMeltiplyStackConfig);
