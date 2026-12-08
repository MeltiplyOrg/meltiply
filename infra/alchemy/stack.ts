import * as Alchemy from "alchemy";
import type { State } from "alchemy/State";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { apiWorkerResource, defaultApiWorkerConfig, type ApiWorkerConfig } from "./api-worker";
import {
  automationWorkerResource,
  defaultAutomationWorkerConfig,
  type AutomationWorkerConfig,
} from "./automation-worker";
import {
  defaultFrontendsConfig,
  frontendAppResource,
  publicSiteResource,
  type FrontendsConfig,
} from "./frontends";
import {
  hyperdriveConnectionResources,
  readHyperdriveUrls,
  verifyDatabaseRoles,
  HyperdriveRoleVerificationError,
  type HyperdriveUrls,
} from "./hyperdrive";
import { QueueConsumerProvider } from "./queue-consumer";
import {
  attachWorkerConsumers,
  defaultQueueTopologyConfig,
  queueResources,
  type QueueTopologyConfig,
} from "./queues";
import { parseStageName, assertValidStageName } from "./stages";
import { stateWorkerResource } from "./state-worker";
import { defaultStorageConfig, assetsBucketResource, type StorageConfig } from "./storage";

export type MeltiplyStackConfig = {
  readonly storage: StorageConfig;
  readonly queues: QueueTopologyConfig;
  readonly automation: AutomationWorkerConfig;
  readonly api: ApiWorkerConfig;
  readonly frontends: FrontendsConfig;
};

export const defaultMeltiplyStackConfig = {
  storage: defaultStorageConfig,
  queues: defaultQueueTopologyConfig,
  automation: defaultAutomationWorkerConfig,
  api: defaultApiWorkerConfig,
  frontends: defaultFrontendsConfig,
} satisfies MeltiplyStackConfig;

type VerifyDatabaseRoles = (
  urls: HyperdriveUrls,
  dev?: boolean,
) => Effect.Effect<void, HyperdriveRoleVerificationError, never>;

export const meltiplyResources = (config: MeltiplyStackConfig, verifyRoles: VerifyDatabaseRoles) =>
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
    const queueTopology = yield* queueResources(stage, config.queues);
    const automationWorker = yield* automationWorkerResource(stage, {
      assets,
      hyperdrive,
      queues: queueTopology,
      config: config.automation,
      dev,
    });
    const queues = config.queues.attachConsumers
      ? yield* attachWorkerConsumers(queueTopology, automationWorker.workerName)
      : queueTopology;
    const stateWorker = yield* stateWorkerResource(stage);
    const apiWorker = yield* apiWorkerResource(stage, {
      assets,
      automationWorker,
      hyperdrive,
      stateWorker,
      config: config.api,
      dev,
    });
    const frontendApp = yield* frontendAppResource(stage, apiWorker, config.frontends);
    const publicSite = yield* publicSiteResource(stage, config.frontends, dev);
    return {
      stage: stageName,
      assets,
      hyperdrive,
      queues,
      stateWorker,
      automationWorker,
      apiWorker,
      frontendApp,
      publicSite,
    };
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
    meltiplyResources(config, verifyRoles),
  );

export const meltiplyStack = makeMeltiplyStack(Cloudflare.state(), defaultMeltiplyStackConfig);
