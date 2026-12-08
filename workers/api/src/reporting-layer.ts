import { Effect, Layer } from "effect";
import type { EffectTransactionClient } from "@meltiply/database";
import {
  createPostHogTransport,
  createReportingServiceLive,
  type ReportingService,
  reportingConfiguration,
  type ReportingTransactionRunner,
} from "@meltiply/reporting";
import { Database } from "./bindings";
import { lazyWithSystemTransactionEffect } from "./database-module";
import type { ApiWorkerEnv } from "./env";

export interface ReportingDependencies {
  reportingServiceLayer?:
    | Layer.Layer<ReportingService, never, never>
    | ((env: ApiWorkerEnv) => Layer.Layer<ReportingService, never, never>);
}

function reportingServiceLive(env: ApiWorkerEnv, transaction: ReportingTransactionRunner) {
  const configuration = reportingConfiguration(env);
  return createReportingServiceLive({
    appVersion: env.VERSION,
    configuration,
    transaction,
    transport: configuration.destination
      ? createPostHogTransport({ destination: configuration.destination })
      : null,
  });
}

export function reportingClientLayer(
  env: ApiWorkerEnv,
  client: EffectTransactionClient,
): Layer.Layer<ReportingService> {
  return reportingServiceLive(env, (operation) => operation(client));
}

export function reportingLayer(
  env: ApiWorkerEnv,
  dependencies: ReportingDependencies = {},
): Layer.Layer<ReportingService, never, Database> {
  const injected = dependencies.reportingServiceLayer;
  if (injected !== undefined) {
    return typeof injected === "function" ? injected(env) : injected;
  }
  return Layer.unwrap(
    Effect.map(Database, (database) =>
      reportingServiceLive(env, (operation) =>
        lazyWithSystemTransactionEffect(operation).pipe(Effect.provideService(Database, database)),
      ),
    ),
  );
}
