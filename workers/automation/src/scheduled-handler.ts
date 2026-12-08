import { elapsedMilliseconds, errorDiagnostic, log } from "@meltiply/observability";
import type { ProviderService } from "@meltiply/providers";
import type { ReportingService } from "@meltiply/reporting";
import { Effect } from "effect";

import type { AssetJobProcessor } from "./assets";
import { registerDiagnostic, scheduledDiagnosticReport } from "./diagnostic-reporting";
import {
  classifyJobError,
  configureJobLogging,
  jobScope,
  recoverJobErrorCause,
  runJobProgram,
  type AutomationJobError,
  type JobScope,
  type PublishQueueResolver,
  type QueuePublisher,
} from "./effect/index";
import type { AutomationEnv } from "./env";
import {
  withLazyModule,
  type AutomationDependencies,
  type WaitUntilExecutionContext,
} from "./handler-support";
import type { OutboxRelayResult } from "./outbox";
import type { RetentionResult } from "./retention";

type ScheduledTier = "daily" | "hourly";

const SCHEDULED_TIERS: Readonly<Record<ScheduledTier, string>> = {
  daily: "0 0 * * *",
  hourly: "0 * * * *",
};

type ScheduledWorkName =
  | "account-analytics-sweep"
  | "asset-maintenance"
  | "distribution-sweep"
  | "due-distribution-scan"
  | "outbox-relay"
  | "provider-sync-sweep"
  | "reply-reconciliation"
  | "improvement-reporting-delivery"
  | "usage-reporting"
  | "retention";

interface ScheduledResults {
  account_analytics: unknown;
  distribution_sweep: unknown;
  due_distributions: unknown;
  maintenance: unknown;
  outbox: unknown;
  provider_sync_sweep: unknown;
  reply_reconciliations: unknown;
  reporting: unknown;
  retention: unknown;
  usage: unknown;
}

interface ScheduledWorkUnit {
  field: keyof ScheduledResults;
  name: ScheduledWorkName;
  run: (
    env: AutomationEnv,
  ) => Effect.Effect<
    unknown,
    AutomationJobError,
    ProviderService | QueuePublisher | PublishQueueResolver | ReportingService
  >;
  tier: ScheduledTier;
}

function emptyScheduledResults(): ScheduledResults {
  return {
    due_distributions: 0,
    outbox: { claimed: 0, dead: 0, failed: 0, published: 0 },
    maintenance: undefined,
    distribution_sweep: 0,
    provider_sync_sweep: { analytics: 0, comments: 0, token_refresh: 0 },
    reply_reconciliations: undefined,
    account_analytics: { failed: 0, recorded: 0, scanned: 0 },
    retention: undefined,
    usage: { considered: 0, queued: 0 },
    reporting: { claimed: 0, delivered: 0, discarded: 0, failed: 0, released: 0, skipped: 0 },
  };
}

function isOutboxRelayResult(value: unknown): value is OutboxRelayResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "claimed" in value &&
    typeof value.claimed === "number" &&
    "dead" in value &&
    typeof value.dead === "number" &&
    "failed" in value &&
    typeof value.failed === "number" &&
    "published" in value &&
    typeof value.published === "number"
  );
}

function isRetentionResult(value: unknown): value is RetentionResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "deleted" in value &&
    typeof value.deleted === "number" &&
    "errors" in value &&
    typeof value.errors === "number"
  );
}

function buildHourlyWork(
  dependencies: AutomationDependencies,
  processorFor: (env: AutomationEnv) => AssetJobProcessor | Promise<AssetJobProcessor>,
): readonly ScheduledWorkUnit[] {
  return [
    {
      field: "due_distributions",
      name: "due-distribution-scan",
      run: withLazyModule(
        dependencies.enqueueDue,
        () => import("./distribution"),
        (module, env) => module.enqueueDueDistributions(env),
      ),
      tier: "hourly",
    },
    {
      field: "outbox",
      name: "outbox-relay",
      run: withLazyModule(
        dependencies.relay,
        () => import("./outbox"),
        (module, env) => module.relayOutbox(env),
      ),
      tier: "hourly",
    },
    {
      field: "maintenance",
      name: "asset-maintenance",
      run: (env) =>
        Effect.flatMap(
          Effect.tryPromise({
            catch: classifyJobError,
            try: () => Promise.resolve(processorFor(env)),
          }),
          (processor) => processor.runMaintenance,
        ),
      tier: "hourly",
    },
    {
      field: "distribution_sweep",
      name: "distribution-sweep",
      run: withLazyModule(
        dependencies.sweepDue,
        () => import("./distribution"),
        (module, env) => module.sweepDueDistributions(env),
      ),
      tier: "hourly",
    },
    {
      field: "provider_sync_sweep",
      name: "provider-sync-sweep",
      run: withLazyModule(
        dependencies.sweepProviderDue,
        () => import("./provider-sync"),
        (module, env) => module.sweepDueProviderJobs(env),
      ),
      tier: "hourly",
    },
    {
      field: "reply_reconciliations",
      name: "reply-reconciliation",
      run: withLazyModule(
        dependencies.enqueueDueReplyReconciliations,
        () => import("./reply-reconciliation"),
        (module, env) => module.enqueueDueReplyReconciliations(env),
      ),
      tier: "hourly",
    },
    {
      field: "account_analytics",
      name: "account-analytics-sweep",
      run: withLazyModule(
        dependencies.sweepAccountAnalytics,
        () => import("./account-analytics"),
        (module, env) => module.sweepAccountAnalytics(env),
      ),
      tier: "hourly",
    },
  ];
}

function buildDailyWork(dependencies: AutomationDependencies): readonly ScheduledWorkUnit[] {
  return [
    {
      field: "retention",
      name: "retention",
      run: withLazyModule(
        dependencies.runRetention,
        () => import("./retention"),
        (module, env) => module.runRetention(env),
      ),
      tier: "daily",
    },
    {
      field: "usage",
      name: "usage-reporting",
      run: withLazyModule(
        dependencies.enqueueDailyUsageReport,
        () => import("./usage-reporting"),
        (module, env) => module.enqueueDailyUsageReport(env),
      ),
      tier: "daily",
    },
    {
      field: "reporting",
      name: "improvement-reporting-delivery",
      run: (_env) =>
        dependencies.deliverImprovementReports ??
        Effect.flatMap(
          Effect.tryPromise({
            catch: (cause) => classifyJobError(cause),
            try: () => import("./reporting"),
          }),
          (module) => module.deliverImprovementReports,
        ),
      tier: "daily",
    },
  ];
}

function reportScheduledFailures(
  env: AutomationEnv,
  executionCtx: WaitUntilExecutionContext,
  scheduledContext: JobScope["logContext"],
  startedAt: number,
  failures: readonly { cause: unknown; unit: ScheduledWorkName }[],
) {
  for (const failure of failures) {
    log("error", scheduledContext, {
      error_code: "scheduled_job_failed",
      event: "automation_scheduled",
      job: "scheduled_maintenance",
      latency_ms: elapsedMilliseconds(startedAt),
      outcome: "failed",
      scheduled_work: failure.unit,
      ...errorDiagnostic(failure.cause),
      retry_class: "platform_retry",
    });
    registerDiagnostic(
      executionCtx,
      env,
      scheduledDiagnosticReport(failure.cause, failure.unit),
      scheduledContext,
    );
  }
}

export function createScheduledHandler(
  dependencies: AutomationDependencies,
  processorFor: (env: AutomationEnv) => AssetJobProcessor | Promise<AssetJobProcessor>,
) {
  const scheduledWork: readonly ScheduledWorkUnit[] = [
    ...buildHourlyWork(dependencies, processorFor),
    ...buildDailyWork(dependencies),
  ];
  return async (
    controller: ScheduledController | null | undefined,
    bindings: AutomationEnv,
    executionCtx: WaitUntilExecutionContext,
  ) => {
    const env = { ...bindings };
    configureJobLogging(env);
    const startedAt = performance.now();
    const jobId = crypto.randomUUID();
    const scheduledScope = jobScope(
      env,
      { jobId, source: "scheduled", traceId: jobId },
      {
        ...(dependencies.queuePublisherLayer
          ? { queuePublisherLayer: dependencies.queuePublisherLayer(env) }
          : {}),
      },
    );
    const cron = controller?.cron;
    const tierRuns: Record<ScheduledTier, boolean> = {
      daily: !cron || cron === SCHEDULED_TIERS.daily,
      hourly: !cron || cron === SCHEDULED_TIERS.hourly,
    };
    const results = emptyScheduledResults();
    const failures: Array<{ cause: unknown; unit: ScheduledWorkName }> = [];
    for (const unit of scheduledWork.filter((entry) => tierRuns[entry.tier])) {
      const unitStartedAt = performance.now();
      const programExit = await runJobProgram(
        Effect.suspend(() => unit.run(env)),
        scheduledScope.runtimeLayer,
      );
      if (programExit._tag === "Success") {
        results[unit.field] = programExit.value;
        log("info", scheduledScope.logContext, {
          event: "automation_scheduled",
          job: unit.name,
          latency_ms: elapsedMilliseconds(unitStartedAt),
          outcome: "succeeded",
          retry_class: "none",
        });
        continue;
      }
      failures.push({ cause: recoverJobErrorCause(programExit.cause), unit: unit.name });
    }
    const [firstFailure] = failures;
    if (firstFailure) {
      reportScheduledFailures(env, executionCtx, scheduledScope.logContext, startedAt, failures);
      throw firstFailure.cause;
    }
    const relayResult = isOutboxRelayResult(results.outbox)
      ? results.outbox
      : { claimed: 0, dead: 0, failed: 0, published: 0 };
    const retention = isRetentionResult(results.retention) ? results.retention : undefined;
    const partial = relayResult.failed > 0 || relayResult.dead > 0 || (retention?.errors ?? 0) > 0;
    log("info", scheduledScope.logContext, {
      ...results,
      event: "automation_scheduled",
      job: "scheduled_maintenance",
      latency_ms: elapsedMilliseconds(startedAt),
      outcome: partial ? "partial" : "ok",
      retry_class: partial ? "platform_retry" : "none",
    });
  };
}
