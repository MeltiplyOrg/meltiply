import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { defineQuery, noInput } from "./operation";

const FlowNode = z.strictObject({
  key: z.string(),
  label: z.string(),
  kind: z.enum([
    "client",
    "edge",
    "api",
    "service",
    "database",
    "queue",
    "workflow",
    "storage",
    "provider",
    "auth",
  ]),
});

const FlowEdge = z.strictObject({
  from: z.string(),
  to: z.string(),
  label: z.string(),
  flows: z.array(z.string()),
});

const FlowGraph = z.strictObject({ nodes: z.array(FlowNode), edges: z.array(FlowEdge) });

const metadata = z.record(z.string(), z.unknown());

const FlowRun = z.strictObject({
  created_at: z.string(),
  duration_ms: z.number().nullable(),
  entrypoint: z.string(),
  environment: z.string(),
  error_code: z.string().nullable(),
  finished_at: z.string().nullable(),
  id: z.string(),
  metadata,
  org_id: z.string().nullable(),
  request_id: z.string(),
  retryable: z.boolean().nullable(),
  started_at: z.string(),
  status: z.string(),
  trace_id: z.string(),
});

const FlowStep = z.strictObject({
  attempt: z.number(),
  duration_ms: z.number().nullable(),
  error_code: z.string().nullable(),
  finished_at: z.string().nullable(),
  id: z.string(),
  job_id: z.string().nullable(),
  metadata,
  node_key: z.string(),
  node_type: z.string(),
  operation: z.string(),
  org_id: z.string().nullable(),
  parent_step_id: z.string().nullable(),
  provider: z.string().nullable(),
  queue_name: z.string().nullable(),
  request_id: z.string().nullable(),
  retryable: z.boolean().nullable(),
  service: z.string(),
  started_at: z.string(),
  status: z.string(),
  trace_id: z.string(),
  workflow_id: z.string().nullable(),
});

export type FlowGraphRecord = z.output<typeof FlowGraph>;
export type FlowRunRecord = z.output<typeof FlowRun>;
export type FlowStepRecord = z.output<typeof FlowStep>;

// A malformed run id is an unknown run, not a bad request: the explorer answers 404 or no steps.
const runParams = z.object({
  run_id: z.string().transform((value) => (isUuid(value) ? value : null)),
});

// Every value is accepted. `limit` is truncated and clamped to 1-200, and falls back to 50.
const runsQuery = z.object({
  limit: z
    .string()
    .optional()
    .transform((raw) => Math.min(Math.max(Math.trunc(Number(raw ?? "50")) || 50, 1), 200)),
  environment: z.string().optional(),
  status: z.string().optional(),
});

// Not in openapi.yaml: local and test builds only; every other environment answers 404.
export const getFlowGraph = defineQuery({
  method: "get",
  path: "/flows/graph",
  operationId: "getFlowGraph",
  summary: "Read the request-flow graph",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Nodes and edges of the request flow.", schema: FlowGraph },
  errors: [401, 404],
});

export const listFlowRuns = defineQuery({
  method: "get",
  path: "/flows/runs",
  operationId: "listFlowRuns",
  summary: "List recent flow runs of the Workspace",
  params: noInput,
  query: runsQuery,
  status: 200,
  success: { description: "Recent runs.", schema: z.strictObject({ runs: z.array(FlowRun) }) },
  errors: [401, 404],
});

export const getFlowRun = defineQuery({
  method: "get",
  path: "/flows/runs/{run_id}",
  operationId: "getFlowRun",
  summary: "Read one flow run",
  params: runParams,
  query: noInput,
  status: 200,
  success: { description: "The run.", schema: z.strictObject({ run: FlowRun }) },
  errors: [401, 404],
});

export const listFlowSteps = defineQuery({
  method: "get",
  path: "/flows/runs/{run_id}/steps",
  operationId: "listFlowSteps",
  summary: "List the steps of one flow run",
  params: runParams,
  query: noInput,
  status: 200,
  success: {
    description: "The steps, or none for an unknown run.",
    schema: z.strictObject({ steps: z.array(FlowStep) }),
  },
  errors: [401, 404],
});
