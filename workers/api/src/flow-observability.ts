import { Effect, Predicate, Context as Services } from "effect";
import { requireActor } from "./authorization";
import type { EffectTransactionClient } from "@meltiply/database";
import { isoDateTime, isoDateTimeOrNull } from "@meltiply/domain";
import type { Context, Hono } from "hono";
import { createFlowLedgerRecorder, flowExplorerEnabled } from "@meltiply/observability";

export { flowExplorerEnabled };

import { CoreApiError } from "./api-errors";
import {
  Database,
  hasConnectionString,
  type DatabaseBinding,
  type ApiWorkerEnvironment,
} from "./bindings";
import * as flows from "./contract/flows";
import type { FlowGraphRecord, FlowRunRecord, FlowStepRecord } from "./contract/flows";
import { registerQuery } from "./contract/register";
import { lazyWithSystemTransactionEffect } from "./database-module";
import { fromPromise } from "./effect/route";
import type { ApiWorkerEnv } from "./env";

async function runWithSystemTransaction<T, E>(
  database: DatabaseBinding,
  operation: (client: EffectTransactionClient) => Effect.Effect<T, E>,
): Promise<T> {
  return Effect.runPromise(
    Effect.provideService(lazyWithSystemTransactionEffect(operation), Database, database),
  );
}

const FLOW_NODES: FlowGraphRecord["nodes"] = [
  { key: "browser", label: "Browser (React app)", kind: "client" },
  { key: "edge", label: "Cloudflare Edge", kind: "edge" },
  { key: "api", label: "API Worker", kind: "api" },
  { key: "core", label: "Core services", kind: "service" },
  { key: "auth", label: "Better Auth / Cloudflare Access", kind: "auth" },
  { key: "database", label: "PostgreSQL (Hyperdrive)", kind: "database" },
  { key: "outbox", label: "Outbox", kind: "database" },
  { key: "queue", label: "Cloudflare Queue", kind: "queue" },
  { key: "automation", label: "Automation Worker", kind: "workflow" },
  { key: "workflow", label: "Cloudflare Workflow", kind: "workflow" },
  { key: "state", label: "State DO (OAuth)", kind: "workflow" },
  { key: "r2", label: "R2 Storage", kind: "storage" },
  { key: "cache", label: "Edge / KV cache", kind: "storage" },
  { key: "providers", label: "Social providers", kind: "provider" },
];

const FLOW_EDGES: FlowGraphRecord["edges"] = [
  { from: "browser", to: "edge", label: "HTTPS request", flows: ["all"] },
  { from: "edge", to: "api", label: "route to Worker", flows: ["all"] },
  { from: "edge", to: "cache", label: "cached response", flows: ["read"] },
  { from: "api", to: "auth", label: "session / Access verify", flows: ["auth"] },
  { from: "api", to: "core", label: "service call", flows: ["all"] },
  { from: "core", to: "database", label: "Hyperdrive SQL", flows: ["all"] },
  { from: "api", to: "outbox", label: "enqueue event", flows: ["publish"] },
  { from: "outbox", to: "queue", label: "publish message", flows: ["publish"] },
  { from: "queue", to: "automation", label: "consume message", flows: ["publish"] },
  { from: "automation", to: "workflow", label: "reply workflow", flows: ["publish"] },
  { from: "automation", to: "database", label: "Hyperdrive SQL", flows: ["publish"] },
  { from: "automation", to: "providers", label: "provider API call", flows: ["publish"] },
  { from: "api", to: "state", label: "OAuth state DO", flows: ["auth"] },
  { from: "api", to: "r2", label: "asset upload / download", flows: ["assets"] },
  { from: "api", to: "providers", label: "provider API call", flows: ["publish", "analytics"] },
];

export const flowGraph = (): FlowGraphRecord => ({
  edges: FLOW_EDGES,
  nodes: FLOW_NODES,
});

interface FlowRunRow extends Record<string, unknown> {
  created_at: string | Date;
  duration_ms: string | number | null;
  entrypoint: string;
  environment: string;
  error_code: string | null;
  finished_at: string | Date | null;
  id: string;
  metadata: unknown;
  org_id: string | null;
  request_id: string;
  retryable: boolean | null;
  started_at: string | Date;
  status: string;
  trace_id: string;
}

interface FlowStepRow extends Record<string, unknown> {
  attempt: number;
  duration_ms: string | number | null;
  error_code: string | null;
  finished_at: string | Date | null;
  id: string;
  job_id: string | null;
  metadata: unknown;
  node_key: string;
  node_type: string;
  operation: string;
  org_id: string | null;
  parent_step_id: string | null;
  provider: string | null;
  queue_name: string | null;
  request_id: string | null;
  retryable: boolean | null;
  service: string;
  started_at: string | Date;
  status: string;
  trace_id: string;
  workflow_id: string | null;
}

function numberOrNull(value: string | number | null): number | null {
  if (value === null) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function metadataObject(value: unknown): Record<string, unknown> {
  if (Predicate.isObject(value)) {
    return value;
  }
  return {};
}

function runRowToRecord(row: FlowRunRow): FlowRunRecord {
  return {
    created_at: isoDateTime(row.created_at),
    duration_ms: numberOrNull(row.duration_ms),
    entrypoint: row.entrypoint,
    environment: row.environment,
    error_code: row.error_code,
    finished_at: isoDateTimeOrNull(row.finished_at),
    id: row.id,
    metadata: metadataObject(row.metadata),
    org_id: row.org_id,
    request_id: row.request_id,
    retryable: row.retryable,
    started_at: isoDateTime(row.started_at),
    status: row.status,
    trace_id: row.trace_id,
  };
}

function stepRowToRecord(row: FlowStepRow): FlowStepRecord {
  return {
    attempt: row.attempt,
    duration_ms: numberOrNull(row.duration_ms),
    error_code: row.error_code,
    finished_at: isoDateTimeOrNull(row.finished_at),
    id: row.id,
    job_id: row.job_id,
    metadata: metadataObject(row.metadata),
    node_key: row.node_key,
    node_type: row.node_type,
    operation: row.operation,
    org_id: row.org_id,
    parent_step_id: row.parent_step_id,
    provider: row.provider,
    queue_name: row.queue_name,
    request_id: row.request_id,
    retryable: row.retryable,
    service: row.service,
    started_at: isoDateTime(row.started_at),
    status: row.status,
    trace_id: row.trace_id,
    workflow_id: row.workflow_id,
  };
}

interface FlowRecorder {
  finishStep(
    stepId: string,
    outcome: {
      errorCode?: string;
      retryable?: boolean;
      status: "failed" | "succeeded" | "skipped";
    },
  ): Promise<void>;
  finishRun(
    runId: string,
    outcome: {
      errorCode?: string;
      retryable?: boolean;
      status: "cancelled" | "failed" | "succeeded";
    },
  ): Promise<void>;
  recordStep(input: {
    attempt?: number;
    jobId?: string;
    metadata?: Record<string, unknown>;
    nodeKey: string;
    operation: string;
    orgId?: string;
    parentStepId?: string;
    provider?: string;
    queueName?: string;
    requestId?: string;
    runId: string;
    service: string;
    traceId: string;
    workflowId?: string;
  }): Promise<string | null>;
  startRun(input: {
    entrypoint: string;
    metadata?: Record<string, unknown>;
    orgId?: string;
    requestId: string;
    traceId: string;
  }): Promise<string | null>;
}

const recorderCache = new WeakMap<object, FlowRecorder>();

export function flowRecorderFor(env: ApiWorkerEnv, database: DatabaseBinding): FlowRecorder {
  const cacheKey: object = database.system ?? env;
  const cached = recorderCache.get(cacheKey);
  if (cached) return cached;
  const ledger = createFlowLedgerRecorder({
    env: { ...env, DB_SYSTEM: database.system },
    runTransaction: (operation) => runWithSystemTransaction(database, operation),
    service: "api",
  });
  const recorder: FlowRecorder = {
    async finishRun(runId, outcome) {
      await ledger.finishRun(runId, outcome);
    },
    async finishStep(stepId, outcome) {
      await ledger.finishStep(stepId, outcome);
    },
    async recordStep(input) {
      return ledger.recordStep(input);
    },
    async startRun(input) {
      return ledger.startRunForRequest({
        ...input,
        metadata: input.metadata ?? {},
      });
    },
  };
  recorderCache.set(cacheKey, recorder);
  return recorder;
}

const flowNotFound = new CoreApiError(404, "not_found", "The route was not found.");

const flowExplorerGate = (c: Context<ApiWorkerEnvironment>) =>
  flowExplorerEnabled(c.env) ? Effect.void : Effect.fail(flowNotFound);

export function registerFlowRoutes(app: Hono<ApiWorkerEnvironment>): void {
  const gate = { before: flowExplorerGate };

  registerQuery(app, flows.getFlowGraph, () => Effect.sync(flowGraph), undefined, gate);

  registerQuery(
    app,
    flows.listFlowRuns,
    (c, _params, { environment, limit, status }) =>
      Effect.gen(function* () {
        const database = Services.get(c.var.bindings, Database);
        if (!hasConnectionString(database.system)) return { runs: [] };
        const orgId = requireActor(c).workspace.id;
        const runs = yield* fromPromise(() =>
          runWithSystemTransaction(database, (client) =>
            Effect.gen(function* () {
              const parameters: unknown[] = [orgId];
              const clauses: string[] = [`org_id = $1`];
              if (environment) {
                parameters.push(environment);
                clauses.push(`environment = $${parameters.length}`);
              }
              if (status) {
                parameters.push(status);
                clauses.push(`status = $${parameters.length}`);
              }
              parameters.push(limit);
              const result = yield* client.query<FlowRunRow>(
                `SELECT id, environment, trace_id, request_id, org_id, entrypoint, status,
                  error_code, retryable, started_at, finished_at, duration_ms, metadata, created_at
             FROM flow_runs
             WHERE ${clauses.join(" AND ")}
             ORDER BY created_at DESC
             LIMIT $${parameters.length}`,
                parameters,
              );
              return result.rows.map(runRowToRecord);
            }),
          ),
        );
        return { runs };
      }),
    undefined,
    gate,
  );

  registerQuery(
    app,
    flows.getFlowRun,
    (c, { run_id: runId }) =>
      Effect.gen(function* () {
        const database = Services.get(c.var.bindings, Database);
        if (!hasConnectionString(database.system) || runId === null)
          return yield* Effect.fail(flowNotFound);
        const orgId = requireActor(c).workspace.id;
        const run = yield* fromPromise(() =>
          runWithSystemTransaction(database, (client) =>
            client
              .query<FlowRunRow>(
                `SELECT id, environment, trace_id, request_id, org_id, entrypoint, status,
                  error_code, retryable, started_at, finished_at, duration_ms, metadata, created_at
             FROM flow_runs
             WHERE id = $1
               AND org_id = $2`,
                [runId, orgId],
              )
              .pipe(
                Effect.map((result) => (result.rows[0] ? runRowToRecord(result.rows[0]) : null)),
              ),
          ),
        );
        return run ? { run } : yield* Effect.fail(flowNotFound);
      }),
    undefined,
    gate,
  );

  registerQuery(
    app,
    flows.listFlowSteps,
    (c, { run_id: runId }) =>
      Effect.gen(function* () {
        const database = Services.get(c.var.bindings, Database);
        if (!hasConnectionString(database.system) || runId === null) return { steps: [] };
        const orgId = requireActor(c).workspace.id;
        const steps = yield* fromPromise(() =>
          runWithSystemTransaction(database, (client) =>
            client
              .query<FlowStepRow>(
                `SELECT id, run_id, parent_step_id, org_id, node_key, node_type, service, operation,
                  status, attempt, request_id, trace_id, job_id, workflow_id, queue_name, provider,
                  started_at, finished_at, duration_ms, error_code, retryable, metadata
             FROM flow_steps
             WHERE run_id = $1
               AND org_id = $2
             ORDER BY started_at, id`,
                [runId, orgId],
              )
              .pipe(Effect.map((result) => result.rows.map(stepRowToRecord))),
          ),
        );
        return { steps };
      }),
    undefined,
    gate,
  );
}
