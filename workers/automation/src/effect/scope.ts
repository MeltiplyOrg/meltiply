import { Effect, Layer } from "effect";
import type { EffectTransactionClient } from "@meltiply/database";
import { effectLoggerLayer, effectTracerLayer, type LogContext } from "@meltiply/observability";
import {
  createPostHogTransport,
  createReportingServiceLive,
  reportingConfiguration,
  type ReportingConfiguration,
  type ReportingService,
  type ReportingTransactionRunner,
} from "@meltiply/reporting";
import {
  cachedProviderRegistryFromEnvironment,
  createProviderServiceLive,
  type ProviderRegistry,
  type ProviderService,
} from "@meltiply/providers";

import type { AutomationEnv } from "../env";
import type { JobContextData } from "./job-context";
import {
  PublishQueueResolverLive,
  createAssetWorkflowDispatcherLive,
  createQueuePublisherLive,
  createReplyWorkflowDispatcherLive,
} from "./services";
import type {
  AssetWorkflowDispatcher,
  PublishQueueResolver,
  QueuePublisher,
  ReplyWorkflowDispatcher,
} from "./services";

export interface JobScope {
  readonly env: AutomationEnv;
  readonly job: JobContextData;
  readonly logContext: LogContext;
  readonly runtimeLayer: Layer.Layer<
    | QueuePublisher
    | PublishQueueResolver
    | ReplyWorkflowDispatcher
    | AssetWorkflowDispatcher
    | ProviderService
    | ReportingService
  >;
}

export function automationReportingLayer(
  env: AutomationEnv,
  options: {
    readonly configuration?: ReportingConfiguration;
    readonly withTransport?: boolean;
  } = {},
) {
  const configuration = options.configuration ?? reportingConfiguration(env);
  const transaction: ReportingTransactionRunner = (operation) =>
    Effect.flatMap(
      Effect.promise(() => import("../database")),
      (module) =>
        module.withSystemTransactionEffect(env, (client: EffectTransactionClient) =>
          operation(client),
        ),
    );
  const layer = createReportingServiceLive({
    appVersion: env.VERSION,
    configuration,
    transaction,
    transport:
      options.withTransport && configuration.destination
        ? createPostHogTransport({ destination: configuration.destination })
        : null,
  });
  return { configuration, layer };
}

export interface JobScopeOptions {
  readonly providerRegistry?: ProviderRegistry;
  readonly queuePublisherLayer?: Layer.Layer<QueuePublisher>;
}

export function jobScope(
  env: AutomationEnv,
  job: JobContextData,
  options: JobScopeOptions = {},
): JobScope {
  const logContext: LogContext = {
    environment: env.ENVIRONMENT,
    ...(job.jobId ? { job_id: job.jobId } : {}),
    ...(job.requestId ? { request_id: job.requestId } : {}),
    service: "automation",
    trace_id: job.traceId,
    version: env.VERSION,
    ...(job.workflowId ? { workflow_id: job.workflowId } : {}),
  };
  const runtimeLayer = Layer.mergeAll(
    options.queuePublisherLayer ?? createQueuePublisherLive(env),
    PublishQueueResolverLive,
    createReplyWorkflowDispatcherLive(env),
    createAssetWorkflowDispatcherLive(env),
    createProviderServiceLive({
      get: (platform) =>
        (options.providerRegistry ?? cachedProviderRegistryFromEnvironment(env)).get(platform),
    }),
    automationReportingLayer(env, { withTransport: true }).layer,
    effectLoggerLayer(logContext),
    effectTracerLayer(),
  );
  return { env, job, logContext, runtimeLayer };
}
