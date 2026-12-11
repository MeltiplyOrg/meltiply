import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Connection } from "@alchemy.run/cloudflare/Hyperdrive/Connection";
import type { Bucket } from "@alchemy.run/cloudflare/R2/Bucket";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  AutomationWorker,
  automationWorkerImplementation,
} from "../../workers/automation/src/alchemy-worker";
import { automationQueueEventSourceDeploy } from "./automation-event-source";
import { dnsStageSuffix } from "./dns-stage";
import {
  defaultManagedWorkerRuntimeConfig,
  localDevServer,
  managedRuntimeEnv,
  managedRuntimePlainVars,
  type ManagedWorkerRuntimeConfig,
} from "./managed-worker";
import type { WorkloadName, WorkloadQueueTopology } from "./queues";
import type { ParsedStage } from "./stages";
import {
  ephemeralWorkersDev,
  meltiplyWorkerCompatibility,
  meltiplyWorkerObservability,
} from "./worker-defaults";

const mediaProcessorContext = fileURLToPath(
  new URL("../../workers/automation/processor", import.meta.url),
);

export type LocalMediaProcessor =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly buildArgs: Readonly<Record<string, string>>;
      readonly env: Readonly<Record<string, string>>;
    };

export type AutomationWorkerConfig = ManagedWorkerRuntimeConfig & {
  readonly localDevMode?: "worker" | "external";
  readonly localMediaProcessor?: LocalMediaProcessor;
};

export const defaultAutomationWorkerConfig = {
  ...defaultManagedWorkerRuntimeConfig,
} satisfies AutomationWorkerConfig;

export function automationWorkerName(stage: ParsedStage) {
  if (stage.kind === "staging") return "meltiply-automation";
  if (stage.kind === "production") return "meltiply-automation-production";
  return `meltiply-automation-${dnsStageSuffix(stage)}`;
}

export function mediaProcessorName(stage: ParsedStage) {
  return stage.kind === "staging"
    ? "meltiply-media-processor"
    : `meltiply-media-processor-${dnsStageSuffix(stage)}`;
}

export function replyWorkflowName(stage: ParsedStage) {
  return `meltiply-reply-${dnsStageSuffix(stage)}`;
}

export function assetWorkflowName(stage: ParsedStage) {
  return `meltiply-asset-${dnsStageSuffix(stage)}`;
}

const queueFor = (queues: readonly WorkloadQueueTopology[], workload: WorkloadName) => {
  const topology = queues.find((entry) => entry.workload === workload);
  if (!topology) throw new TypeError(`missing queue topology for ${workload}`);
  return topology.queue;
};

function mediaProcessorBinding(stage: ParsedStage, local: LocalMediaProcessor | undefined) {
  if (local?.enabled === false) {
    return Cloudflare.DurableObject("MEDIA_PROCESSOR", {
      className: "MediaProcessorContainer",
      storage: "sqlite",
    });
  }
  return Cloudflare.Container("MediaProcessorContainer", {
    name: mediaProcessorName(stage),
    className: "MediaProcessorContainer",
    context: mediaProcessorContext,
    dockerfile: "Dockerfile",
    instanceType: "standard-3",
    maxInstances: 4,
    schedulingPolicy: "default",
    ...(local === undefined
      ? {}
      : { build: { args: { ...local.buildArgs } }, env: { ...local.env } }),
  });
}

export function automationWorkerResource(
  stage: ParsedStage,
  dependencies: {
    readonly assets: Bucket | undefined;
    readonly hyperdrive: { readonly system: Connection };
    readonly queues: readonly WorkloadQueueTopology[];
    readonly config?: AutomationWorkerConfig;
    readonly dev: boolean;
    readonly attachConsumers?: boolean;
  },
) {
  const config: AutomationWorkerConfig = dependencies.config ?? defaultAutomationWorkerConfig;
  const queues = dependencies.queues;
  const props = Effect.gen(function* () {
    const runtimeEnv = yield* managedRuntimeEnv(
      "automation worker",
      config,
      dependencies.assets,
      dependencies.dev,
    );
    const mail =
      config.local?.mail === false
        ? undefined
        : yield* Cloudflare.Email.SendEmail("MAIL", {
            allowedSenderAddresses: [config.mailFromAddress],
          });
    return {
      name: automationWorkerName(stage),
      main:
        config.local?.main ??
        new URL("../../workers/automation/src/alchemy.ts", import.meta.url).href,
      compatibility: meltiplyWorkerCompatibility,
      observability: meltiplyWorkerObservability,
      workersDev: ephemeralWorkersDev(stage),
      ...localDevServer(config.local),
      ...(config.localDevMode === "external" ? { dev: { mode: "external" as const } } : {}),
      limits: { cpuMs: 300_000 },
      env: {
        ...runtimeEnv,
        DB_SYSTEM: dependencies.hyperdrive.system,
        ...(mail ? { MAIL: mail } : {}),
        REPLY_WORKFLOW: Cloudflare.Workflow("REPLY_WORKFLOW", {
          className: "ReplyWorkflow",
          workflowName: replyWorkflowName(stage),
        }),
        ASSET_WORKFLOW: Cloudflare.Workflow("ASSET_WORKFLOW", {
          className: "AssetWorkflow",
          workflowName: assetWorkflowName(stage),
        }),
        MEDIA_PROCESSOR: mediaProcessorBinding(stage, config.localMediaProcessor),
        ANALYTICS_QUEUE: queueFor(queues, "analytics"),
        ASSET_PROCESSING_QUEUE: queueFor(queues, "asset-processing"),
        CHANNEL_REVOCATION_QUEUE: queueFor(queues, "channel-revocation"),
        COMMENTS_QUEUE: queueFor(queues, "comments"),
        NOTIFICATIONS_QUEUE: queueFor(queues, "notifications"),
        FACEBOOK_PUBLISH_QUEUE: queueFor(queues, "publish-facebook"),
        INSTAGRAM_PUBLISH_QUEUE: queueFor(queues, "publish-instagram"),
        THREADS_PUBLISH_QUEUE: queueFor(queues, "publish-threads"),
        TIKTOK_PUBLISH_QUEUE: queueFor(queues, "publish-tiktok"),
        YOUTUBE_PUBLISH_QUEUE: queueFor(queues, "publish-youtube"),
        REPLIES_QUEUE: queueFor(queues, "replies"),
        TOKEN_REFRESH_QUEUE: queueFor(queues, "token-refresh"),
        ...managedRuntimePlainVars(stage, config),
        RECURRING_COMMENTS_ENABLED: "false",
        PUBLISH_BATCH_CONCURRENCY: "1",
        ...config.local?.vars,
      },
    };
  });

  return Effect.gen(function* () {
    return yield* AutomationWorker;
  }).pipe(
    Effect.provide(
      AutomationWorker.make(
        props,
        automationWorkerImplementation().pipe(
          Effect.provide(
            Layer.mergeAll(
              Cloudflare.Queues.WriteQueueBinding,
              Cloudflare.Telemetry(),
              Cloudflare.Workers.CronEventSourceLive,
              automationQueueEventSourceDeploy({
                attachConsumers: dependencies.attachConsumers ?? false,
                dev: dependencies.dev,
              }),
            ),
          ),
        ),
      ),
    ),
  );
}
