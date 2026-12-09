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
  defaultEdgeConfig,
  operatorAccessResources,
  hostnameFromAppUrl,
  managesZoneSecurity,
  zoneSecurityResources,
  type EdgeConfig,
} from "./edge";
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
import { defaultQueueTopologyConfig, queueResources, type QueueTopologyConfig } from "./queues";
import { parseStageName, assertValidStageName } from "./stages";
import { stateWorkerResource } from "./state-worker";
import { defaultStorageConfig, assetsBucketResource, type StorageConfig } from "./storage";

export type MeltiplyStackConfig = {
  readonly storage: StorageConfig;
  readonly queues: QueueTopologyConfig;
  readonly automation: AutomationWorkerConfig;
  readonly api: ApiWorkerConfig;
  readonly frontends: FrontendsConfig;
  readonly edge: EdgeConfig;
};

export const defaultMeltiplyStackConfig = {
  storage: defaultStorageConfig,
  queues: defaultQueueTopologyConfig,
  automation: defaultAutomationWorkerConfig,
  api: defaultApiWorkerConfig,
  frontends: defaultFrontendsConfig,
  edge: defaultEdgeConfig,
} satisfies MeltiplyStackConfig;

type VerifyDatabaseRoles = (
  urls: HyperdriveUrls,
  dev?: boolean,
) => Effect.Effect<void, HyperdriveRoleVerificationError, never>;

function assertLocalOverridesAreDevOnly(config: MeltiplyStackConfig, dev: boolean) {
  const overrides = [
    config.api.local,
    config.automation.local,
    config.automation.localMediaProcessor,
    config.frontends.localApp,
    config.frontends.localPublicSite,
  ];
  if (!dev && overrides.some((override) => override !== undefined)) {
    throw new TypeError("local development overrides require alchemy dev");
  }
}

export const meltiplyResources = (config: MeltiplyStackConfig, verifyRoles: VerifyDatabaseRoles) =>
  Effect.gen(function* () {
    const stageName = yield* Alchemy.Stage;
    assertValidStageName(stageName);
    const stage = parseStageName(stageName);
    const urls = yield* readHyperdriveUrls;
    const context = yield* Effect.serviceOption(Alchemy.AlchemyContext);
    const dev = Option.isSome(context) && context.value.dev;
    assertLocalOverridesAreDevOnly(config, dev);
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
      attachConsumers: config.queues.attachConsumers,
    });
    const queues = queueTopology;
    const stateWorker = yield* stateWorkerResource(stage);
    const operatorAccess = yield* operatorAccessResources(stage, config.edge.operatorAccess);
    if (operatorAccess !== undefined) {
      if (config.api.accessPolicyAud !== undefined) {
        throw new TypeError(
          "api worker accessPolicyAud must come from the stack operator Access application",
        );
      }
      if (
        config.api.accessTeamDomain === undefined ||
        !/^https:\/\/[a-z0-9.-]+\.cloudflareaccess\.com$/.test(config.api.accessTeamDomain)
      ) {
        throw new TypeError("operator Access requires an HTTPS Cloudflare Access team domain");
      }
    }
    const apiConfig = operatorAccess
      ? {
          ...config.api,
          accessPolicyAud: operatorAccess.application.aud,
          operatorHostname: operatorAccess.hostname,
        }
      : config.api;
    const apiWorker = yield* apiWorkerResource(stage, {
      assets,
      automationWorker,
      hyperdrive,
      stateWorker,
      config: apiConfig,
      dev,
      ...(config.edge.attachCustomDomains === true && operatorAccess !== undefined
        ? { domain: operatorAccess.hostname }
        : {}),
    });
    const edgeConfigured =
      config.edge.attachCustomDomains === true ||
      config.edge.protectedAppHostnames !== undefined ||
      (managesZoneSecurity(stage, config.edge) && config.edge.zoneId !== undefined);
    const appHostname = edgeConfigured ? hostnameFromAppUrl(config.api.appUrl) : undefined;
    const frontendApp = yield* frontendAppResource(stage, apiWorker, config.frontends, {
      ...(config.edge.attachCustomDomains === true && appHostname !== undefined
        ? { domain: appHostname }
        : {}),
    });
    const publicSite = yield* publicSiteResource(stage, config.frontends, dev);
    const zoneSecurity =
      edgeConfigured && appHostname !== undefined
        ? yield* zoneSecurityResources(stage, config.edge, appHostname)
        : undefined;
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
      operatorAccess,
      zoneSecurity,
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

export const meltiplyLocalStack = (config: MeltiplyStackConfig) =>
  makeMeltiplyStack(Alchemy.localState(), config);

export const meltiplyStack = makeMeltiplyStack(Cloudflare.state(), defaultMeltiplyStackConfig);
