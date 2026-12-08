import { apiBindings } from "../src/bindings";
import { databaseOf } from "../test-support/bindings";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { JwtIdentity } from "@meltiply/auth";
import {
  createPostHogTransport,
  createReportingServiceLive,
  reportingConfiguration,
  ReportingService,
  type DeliverySummary,
  type ReportingServiceOptions,
  type ReportingServiceShape,
} from "@meltiply/reporting";
import { Effect } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import { createApiApp } from "../src/app";
import { systemPoolFor, withSystemTransactionEffect } from "../src/database";
import type { ApiRuntimeEnv } from "../src/bindings";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) {
  throw new Error("MELTIPLY_DATABASE_TEST_URL is required for PostgreSQL integration suites");
}

const projectToken = "phc_acceptanceReportingToken";
const workspaceId = "20000000-0000-4000-8000-000000000005";
const ownerUserId = "10000000-0000-4000-8000-000000000001";
const viewerUserId = "10000000-0000-4000-8000-000000000004";

interface CapturedRequest {
  body: Record<string, unknown>;
  url: string;
}

const receiver = {
  mode: {
    kind: "ok",
  } as { kind: "ok" } | { kind: "status"; status: number },
  requests: [] as CapturedRequest[],
  consumed: 0,
  listeners: [] as (() => void)[],
};

const server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8");
    if (text.length > 0) {
      const parsed: unknown = JSON.parse(text);
      receiver.requests.push({
        body:
          parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {},
        url: request.url ?? "",
      });
    }
    for (const listener of receiver.listeners.splice(0)) listener();
    const status = receiver.mode.kind === "status" ? receiver.mode.status : 200;
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(status === 200 ? '{"status":1}' : '{"status":0}');
  });
});

let receiverOrigin = "";

function nextCapture(timeoutMilliseconds = 5_000): Promise<CapturedRequest> {
  if (receiver.requests.length > receiver.consumed) {
    receiver.consumed += 1;
    return Promise.resolve(receiver.requests[receiver.consumed - 1]!);
  }
  let resolveCapture: (captured: CapturedRequest) => void = () => {};
  let rejectCapture: (cause: Error) => void = () => {};
  const promise = new Promise<CapturedRequest>((resolve, reject) => {
    resolveCapture = resolve;
    rejectCapture = reject;
  });
  const timer = setTimeout(
    () => rejectCapture(new Error("no capture request reached the controlled receiver")),
    timeoutMilliseconds,
  );
  receiver.listeners.push(() => {
    clearTimeout(timer);
    receiver.consumed += 1;
    resolveCapture(receiver.requests[receiver.consumed - 1]!);
  });
  return promise;
}

const env: ApiRuntimeEnv = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  DB_AUTHENTICATED: { connectionString } as Hyperdrive,
  DB_SYSTEM: {
    connectionString: integrationDatabaseUrl(process.env.MELTIPLY_DATABASE_TEST_URL, "system"),
  } as Hyperdrive,
  DEPLOYMENT_CATEGORY: "selfhosted",
  ENVIRONMENT: "test",
  TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  VERSION: "1.0.0-target.0",
};

const identities = {
  owner: { email: "alpha@meltiply.local", emailVerified: true, subject: "auth_user_local_alpha" },
  viewer: { email: "delta@meltiply.local", emailVerified: true, subject: "auth_user_local_delta" },
} satisfies Record<string, JwtIdentity>;
const identityByToken = new Map(Object.entries(identities));

const app = createApiApp({
  verifyJwtToken: async (_env, token) => {
    const identity = identityByToken.get(token);
    if (!identity) throw new Error(`unregistered test token: ${token}`);
    return identity;
  },
});

function request(
  path: string,
  role: keyof typeof identities,
  init: { body?: unknown; idempotencyKey?: string; method?: string } = {},
) {
  return app.request(
    `/api/v1${path}`,
    {
      headers: {
        Authorization: `Bearer ${role}`,
        "Content-Type": "application/json",
        "Idempotency-Key": init.idempotencyKey ?? randomUUID(),
      },
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    },
    env,
  );
}

type CategoryBody = {
  decision_at: string | null;
  effective: boolean;
  interval_started_at: string | null;
  reason: string;
  requested: boolean;
};

interface PolicyBody {
  categories: { diagnostics: CategoryBody; usage: CategoryBody };
  destination_configured: boolean;
  disclosure_version: number;
  installation_reporting_id: string | null;
  operator_forced_off: boolean;
  owner_can_change: boolean;
}

interface FeedbackBody {
  delivery_status: string;
  discovery_source: string | null;
  shared: boolean;
  submitted_at: string | null;
}

async function readPolicy(role: keyof typeof identities = "owner"): Promise<PolicyBody> {
  const response = await request("/installation/reporting", role);
  expect(response.status).toBe(200);
  return response.json<PolicyBody>();
}

function setPreferences(
  usage: boolean,
  diagnostics: boolean,
  role: keyof typeof identities = "owner",
) {
  return request("/installation/reporting", role, {
    body: { diagnostics, usage },
    method: "PUT",
  });
}

async function resetReportingState() {
  const database = systemPoolFor(databaseOf(env));
  await database.query("DELETE FROM reporting_pending_reports");
  await database.query("DELETE FROM reporting_attribution_responses");
  await database.query("DELETE FROM reporting_preferences");
  await database.query("DELETE FROM workspace_audit_entries WHERE action LIKE 'reporting.%'");
  await database.query(
    `UPDATE org_members SET role = 'viewer', updated_at = now()
     WHERE org_id = $1 AND user_id = $2`,
    [workspaceId, viewerUserId],
  );
  await database.query("UPDATE users SET installation_owner = FALSE WHERE installation_owner");
  await database.query("UPDATE users SET installation_owner = TRUE WHERE email = $1", [
    "alpha@meltiply.local",
  ]);
}

function reportingService(
  options: Partial<Pick<ReportingServiceOptions, "now" | "transport">> = {},
) {
  const configuration = reportingConfiguration(env);
  return createReportingServiceLive({
    appVersion: env.VERSION,
    configuration,
    now: options.now,
    transaction: (operation) =>
      Effect.provide(withSystemTransactionEffect(operation), apiBindings(env)),
    transport:
      options.transport ??
      (configuration.destination
        ? createPostHogTransport({ destination: configuration.destination })
        : null),
  });
}

function withReporting<A, E>(
  program: (service: ReportingServiceShape) => Effect.Effect<A, E>,
  options: Partial<Pick<ReportingServiceOptions, "now" | "transport">> = {},
): Promise<A> {
  return Effect.runPromise(
    Effect.provide(Effect.flatMap(ReportingService, program), reportingService(options)),
  );
}

function enqueueUsage(reportDate = "2026-01-02"): Promise<"queued" | "skipped"> {
  return withReporting(
    (reporting) =>
      reporting.enqueueUsageReport({
        channels: { threads: 2 },
        engagement: {
          threads: {
            asOf: "2026-01-02T00:00:00.000Z",
            comments: 4,
            distributions: 1,
            reactions: 7,
            shares: null,
            views: 120,
          },
        },
        engagementAsOf: "2026-01-02T00:00:00.000Z",
        engagementCoverage: {
          measured: 1,
          missing: 0,
          truncated: false,
          unsupportedMetrics: [],
        },
        publications: { distributions: { threads: 1 }, posts: 1 },
        reportDate,
      }),
    { transport: null },
  );
}

function runDelivery(limit = 10): Promise<DeliverySummary> {
  return withReporting((reporting) => reporting.deliverPending({ limit }));
}

async function pendingRows() {
  const result = await systemPoolFor(databaseOf(env)).query<{
    attempts: number;
    category: string;
    event_timestamp: Date;
    event_uuid: string;
    last_error_code: string | null;
    logical_id: string;
    state: string;
  }>(
    `SELECT category, logical_id, state, attempts, event_uuid, event_timestamp, last_error_code
     FROM reporting_pending_reports ORDER BY created_at`,
  );
  return result.rows;
}

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  receiverOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await resetReportingState();
});

beforeEach(async () => {
  receiver.mode = { kind: "ok" };
  receiver.requests = [];
  receiver.consumed = 0;
  receiver.listeners = [];
  env.REPORTING_POSTHOG_HOST = receiverOrigin;
  env.REPORTING_POSTHOG_PROJECT_TOKEN = projectToken;
  env.REPORTING_FORCED_OFF = undefined;
  await resetReportingState();
});

afterEach(async () => {
  await resetReportingState();
});

describe("reporting policy over real HTTP", () => {
  it("defaults both categories to off with no installation identity", async () => {
    const policy = await readPolicy();

    expect(policy).toMatchObject({
      destination_configured: true,
      disclosure_version: 1,
      installation_reporting_id: null,
      operator_forced_off: false,
      owner_can_change: true,
    });
    expect(policy.categories.usage).toMatchObject({
      decision_at: null,
      effective: false,
      interval_started_at: null,
      reason: "not_requested",
      requested: false,
    });
    expect(policy.categories.diagnostics).toMatchObject({
      effective: false,
      reason: "not_requested",
      requested: false,
    });
  });

  it("creates the pseudonymous identity only on the first opt-in and audits the decision", async () => {
    expect((await readPolicy()).installation_reporting_id).toBeNull();

    const response = await setPreferences(true, false);
    expect(response.status).toBe(200);
    const updated = await response.json<PolicyBody>();

    expect(updated.installation_reporting_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(updated.categories.usage).toMatchObject({ effective: true, requested: true });
    expect(updated.categories.diagnostics).toMatchObject({ effective: false, requested: false });

    const audit = await systemPoolFor(databaseOf(env)).query<{
      action: string;
      after_state: unknown;
    }>(
      `SELECT action, after_state FROM workspace_audit_entries
       WHERE org_id = $1 AND action = 'reporting.preferences_updated'
       ORDER BY created_at DESC LIMIT 1`,
      [workspaceId],
    );
    expect(audit.rows[0]?.after_state).toMatchObject({ usage: true, usage_effective: true });
    expect(JSON.stringify(audit.rows[0]?.after_state)).not.toContain(
      updated.installation_reporting_id!,
    );
  });

  it("keeps usage and diagnostics independent", async () => {
    await setPreferences(false, true);
    const policy = await readPolicy();

    expect(policy.categories.diagnostics.effective).toBe(true);
    expect(policy.categories.usage.effective).toBe(false);
    expect(policy.categories.usage.reason).toBe("not_requested");
  });

  it("rejects an unknown body field and a non-boolean choice", async () => {
    const unknownField = await request("/installation/reporting", "owner", {
      body: { diagnostics: false, tracker: true, usage: false },
      method: "PUT",
    });
    expect(unknownField.status).toBe(400);

    const wrongType = await request("/installation/reporting", "owner", {
      body: { diagnostics: false, usage: "yes" },
      method: "PUT",
    });
    expect(wrongType.status).toBe(400);
  });

  it("lets a member read the disclosure but not change it", async () => {
    expect((await readPolicy("viewer")).owner_can_change).toBe(false);

    const denied = await setPreferences(true, true, "viewer");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      error: { code: "installation_owner_required" },
    });
  });

  it("follows ownership transfer rather than the original setup identity", async () => {
    const database = systemPoolFor(databaseOf(env));
    await database.query("UPDATE users SET installation_owner = FALSE WHERE id = $1", [
      ownerUserId,
    ]);
    await database.query("UPDATE users SET installation_owner = TRUE WHERE id = $1", [
      viewerUserId,
    ]);

    expect((await setPreferences(true, true, "owner")).status).toBe(403);
    expect((await setPreferences(true, true, "viewer")).status).toBe(200);
  });

  it("replays an idempotent preference change without a second audit entry", async () => {
    const key = randomUUID();
    const first = await request("/installation/reporting", "owner", {
      body: { diagnostics: true, usage: true },
      idempotencyKey: key,
      method: "PUT",
    });
    expect(first.status).toBe(200);

    const replay = await request("/installation/reporting", "owner", {
      body: { diagnostics: true, usage: true },
      idempotencyKey: key,
      method: "PUT",
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");

    const audit = await systemPoolFor(databaseOf(env)).query<{ count: string }>(
      `SELECT count(*)::text AS count FROM workspace_audit_entries
       WHERE org_id = $1 AND action = 'reporting.preferences_updated'`,
      [workspaceId],
    );
    expect(audit.rows[0]?.count).toBe("1");
  });

  it("reports requested but ineffective when the operator forces reporting off", async () => {
    await setPreferences(true, true);
    env.REPORTING_FORCED_OFF = "true";

    const policy = await readPolicy();
    expect(policy.operator_forced_off).toBe(true);
    expect(policy.categories.usage).toMatchObject({
      effective: false,
      reason: "operator_disabled",
      requested: true,
    });
    expect(policy.categories.diagnostics.reason).toBe("operator_disabled");
  });

  it("reports requested but ineffective when the destination is missing", async () => {
    await setPreferences(true, true);
    env.REPORTING_POSTHOG_PROJECT_TOKEN = undefined;

    const policy = await readPolicy();
    expect(policy.destination_configured).toBe(false);
    expect(policy.categories.usage).toMatchObject({
      effective: false,
      reason: "destination_unavailable",
      requested: true,
    });
  });

  it("reports an unreadable stored preference schema as unavailable", async () => {
    await setPreferences(true, true);
    await systemPoolFor(databaseOf(env)).query(
      "UPDATE reporting_preferences SET schema_version = 99",
    );

    const policy = await readPolicy();
    expect(policy.categories.usage.reason).toBe("preference_unavailable");
    expect(policy.categories.usage.effective).toBe(false);
  });
});

describe("discovery-source feedback", () => {
  it("records a local choice without sharing and without an attribution event", async () => {
    const response = await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "prefer_not_to_say" },
    });
    expect(response.status).toBe(200);
    const recorded = await response.json<FeedbackBody>();
    expect(recorded).toMatchObject({ delivery_status: "not_recorded", shared: false });
    expect(receiver.requests).toHaveLength(0);
    expect(await pendingRows()).toHaveLength(0);
  });

  it("never claims a delivery it has not confirmed", async () => {
    receiver.mode = { kind: "status", status: 503 };
    const response = await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "github" },
    });
    expect(response.status).toBe(200);
    expect((await response.json<FeedbackBody>()).delivery_status).toBe("pending");

    const read = await request("/installation/reporting/feedback", "owner");
    expect((await read.json<FeedbackBody>()).delivery_status).toBe("pending");
  });

  it("reports delivered only after the destination accepts the report", async () => {
    await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "github" },
    });
    const summary = await runDelivery();

    expect(summary.delivered).toBe(1);
    expect(receiver.requests).toHaveLength(1);
    const read = await request("/installation/reporting/feedback", "owner");
    expect((await read.json<FeedbackBody>()).delivery_status).toBe("delivered");
  });

  it("reuses the recorded logical identity and the frozen event identity on a retry", async () => {
    const first = await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "github" },
    });
    const firstBody = await first.json<FeedbackBody>();

    const second = await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "search_engine" },
    });
    const secondBody = await second.json<FeedbackBody>();

    expect(secondBody.submitted_at).toBe(firstBody.submitted_at);
    expect(secondBody.discovery_source).toBe("github");
    const rows = await pendingRows();
    expect(rows).toHaveLength(1);

    const before = rows[0]!;
    await runDelivery();
    const after = (await pendingRows())[0]!;
    expect(after.event_uuid).toBe(before.event_uuid);
    expect(after.event_timestamp).toEqual(before.event_timestamp);

    const attribution = await systemPoolFor(databaseOf(env)).query(
      "SELECT id FROM reporting_attribution_responses",
    );
    expect(attribution.rows).toHaveLength(1);
  });

  it("uses a separate random identity from the installation reporting id", async () => {
    await setPreferences(true, true);
    const policy = await readPolicy();
    await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "github" },
    });
    await runDelivery();

    const captured = receiver.requests.at(-1)!;
    expect(captured.body.distinct_id).not.toBe(policy.installation_reporting_id);
    expect(captured.body.event).toBe("meltiply_feedback_discovery_source");
  });

  it("rejects an answer outside the fixed enumeration", async () => {
    const response = await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "a blog post I read" },
    });
    expect(response.status).toBe(400);
  });

  it("is Owner-only", async () => {
    const response = await request("/installation/reporting/feedback", "viewer", {
      body: { discovery_source: "github" },
    });
    expect(response.status).toBe(403);
  });

  it("still shares when neither reporting category is enabled", async () => {
    const response = await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "ai_assistant" },
    });
    expect(response.status).toBe(200);
    expect((await readPolicy()).categories.usage.effective).toBe(false);
    expect(await runDelivery()).toMatchObject({ delivered: 1 });
    expect(receiver.requests.at(-1)!.body.event).toBe("meltiply_feedback_discovery_source");
  });
});

describe("diagnostic ingestion", () => {
  it("queues nothing before diagnostics consent exists", async () => {
    const response = await request("/installation/reporting/diagnostics", "owner", {
      body: { category: "request_failure", error_name: "TypeError", operation: "publish" },
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: false, reason: "category_disabled" });
    expect(receiver.requests).toHaveLength(0);
    expect(await pendingRows()).toHaveLength(0);
  });

  it("saves locally and delivers through the controlled receiver after consent", async () => {
    await setPreferences(false, true);
    const response = await request("/installation/reporting/diagnostics", "owner", {
      body: {
        category: "request_failure",
        error_name: "TypeError",
        error_stack: "    at syncComments (workers/automation/src/provider-sync.ts:88:11)",
        operation: "inbox",
        platform: "threads",
      },
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true, reason: "queued" });

    const captured = await nextCapture();
    expect(captured.url).toBe("/i/v0/e/");
    expect(captured.body).toMatchObject({ api_key: projectToken, event: "$exception" });
    const properties = captured.body.properties as Record<string, unknown>;
    expect(properties).toMatchObject({
      $exception_level: "error",
      diagnostic_category: "request_failure",
      operation_category: "inbox",
      platform: "threads",
      schema_version: 1,
    });
    expect(properties.$process_person_profile).toBe(false);
  });

  it("rejects a category or operation outside the fixed enums", async () => {
    const rejectedCategory = await request("/installation/reporting/diagnostics", "owner", {
      body: { category: "quiet_failure", operation: "publish" },
    });
    expect(rejectedCategory.status).toBe(400);

    const rejectedOperation = await request("/installation/reporting/diagnostics", "owner", {
      body: { category: "request_failure", operation: "do everything" },
    });
    expect(rejectedOperation.status).toBe(400);
  });

  it("keeps an expected Provider condition separate from an unexpected exception", async () => {
    await setPreferences(false, true);
    const response = await request("/installation/reporting/diagnostics", "owner", {
      body: {
        category: "provider_failure",
        error_name: "ProviderAdapterError",
        operation: "publish",
        platform: "threads",
        provider_failure_class: "rate_limit",
      },
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true, reason: "queued" });

    const captured = await nextCapture();
    const properties = captured.body.properties as Record<string, unknown>;
    expect(properties).toMatchObject({
      diagnostic_category: "provider_failure",
      operation_category: "publish",
      platform: "threads",
      provider_failure_class: "rate_limit",
    });
    expect(properties.$exception_list).toMatchObject([
      {
        mechanism: { handled: true },
        type: "ProviderAdapterError",
        value: "provider_failure",
      },
    ]);
  });

  it("drops every sensitive canary from the delivered payload", async () => {
    await setPreferences(false, true);
    const response = await request("/installation/reporting/diagnostics", "owner", {
      body: {
        category: "unhandled_exception",
        error_name: "TypeError",
        error_stack: [
          "TypeError: Post 'Acme launch' failed for alpha@meltiply.local",
          "    at publishDistribution (workers/automation/src/distribution.ts:42:7)",
          "    at fetch (https://api.threads.test/v1/posts?access_token=secret-value)",
          "    at handler (https://cdn.provider.test/bundle.js:1:22)",
        ].join("\n"),
        operation: "publish",
        platform: "threads",
      },
    });
    expect(response.status).toBe(202);

    const captured = await nextCapture();
    const serialized = JSON.stringify(captured.body);
    for (const canary of [
      "Acme launch",
      "alpha@meltiply.local",
      "secret-value",
      "api.threads.test",
      "cdn.provider.test",
      "distribution.ts",
      "publishDistribution",
    ]) {
      expect(serialized, canary).not.toContain(canary);
    }
  });

  it("keeps a repeated failure within one hour as a single report", async () => {
    await setPreferences(false, true);
    const body = {
      category: "request_failure",
      error_name: "TypeError",
      operation: "publish",
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await request("/installation/reporting/diagnostics", "owner", { body });
      expect(response.status).toBe(202);
    }
    expect(await pendingRows()).toHaveLength(1);
  });
});

describe("bounded local delivery", () => {
  it("never enqueues a usage report while the category is off", async () => {
    expect(await enqueueUsage()).toBe("skipped");
    expect(await pendingRows()).toHaveLength(0);
  });

  it("reuses one frozen logical report for a duplicate scheduled run", async () => {
    await setPreferences(true, false);
    expect(await enqueueUsage()).toBe("queued");
    expect(await enqueueUsage()).toBe("skipped");

    const [row] = await pendingRows();
    expect(await pendingRows()).toHaveLength(1);

    await runDelivery();
    const captured = receiver.requests.at(-1)!;
    expect(captured.body.uuid).toBe(row!.event_uuid);
    expect(captured.body.event).toBe("meltiply_usage_daily");
  });

  it("sends the aggregate measurements a maintainer dashboard needs", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    await runDelivery();

    const properties = receiver.requests.at(-1)!.body.properties as Record<string, unknown>;
    expect(properties).toMatchObject({
      channels: { threads: 2 },
      deployment_category: "selfhosted",
      engagement: {
        threads: {
          as_of: "2026-01-02T00:00:00.000Z",
          comments: 4,
          distributions: 1,
          reactions: 7,
          views: 120,
        },
      },
      engagement_as_of: "2026-01-02T00:00:00.000Z",
      engagement_coverage: { measured: 1, missing: 0 },
      publications: { distributions: { threads: 1 }, posts: 1 },
      report_date: "2026-01-02",
      schema_version: 1,
    });
  });

  it("starts a new reporting interval when a category is re-enabled", async () => {
    await setPreferences(true, false);
    const enabled = await readPolicy();
    await setPreferences(false, false);
    const withdrawn = await readPolicy();
    await setPreferences(true, false);
    const reenabled = await readPolicy();

    expect(withdrawn.categories.usage.interval_started_at).toBeNull();
    expect(reenabled.categories.usage.interval_started_at).not.toBe(
      enabled.categories.usage.interval_started_at,
    );
    expect(reenabled.installation_reporting_id).toBe(enabled.installation_reporting_id);
  });

  it("discards the unsent backlog and stops transmitting after withdrawal", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    expect(await pendingRows()).toHaveLength(1);

    await setPreferences(false, false);
    const summary = await runDelivery();

    expect(summary.delivered).toBe(0);
    expect(receiver.requests).toHaveLength(0);
    const [row] = await pendingRows();
    expect(row!.state).toBe("discarded");
    expect(row!.last_error_code).toBe("withdrawn");
  });

  it("re-checks policy before a retry and discards once the operator forces off", async () => {
    await setPreferences(true, false);
    await enqueueUsage();

    receiver.mode = { kind: "status", status: 503 };
    const failed = await runDelivery();
    expect(failed.failed).toBe(1);
    expect((await pendingRows())[0]!.state).toBe("pending");

    env.REPORTING_FORCED_OFF = "true";
    expect((await runDelivery()).claimed).toBe(0);
    expect(receiver.requests).toHaveLength(1);

    await systemPoolFor(databaseOf(env)).query(
      "UPDATE reporting_pending_reports SET available_at = now() - INTERVAL '1 second'",
    );
    const discarded = await runDelivery();
    expect(discarded.delivered).toBe(0);
    expect(discarded.discarded).toBe(1);
    expect((await pendingRows())[0]!.state).toBe("discarded");
    expect((await pendingRows())[0]!.last_error_code).toBe("policy_revoked");
    expect(receiver.requests).toHaveLength(1);
  });

  it("discards a report that outlived the seven-day window instead of sending it late", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports
       SET created_at = now() - INTERVAL '8 days',
           expires_at = now() - INTERVAL '1 day'`,
    );

    const summary = await runDelivery();

    expect(summary.delivered).toBe(0);
    expect(summary.discarded).toBe(1);
    expect(receiver.requests).toHaveLength(0);
    expect((await pendingRows())[0]!.last_error_code).toBe("expired");
  });

  it("records a non-retryable rejection as discarded rather than retrying forever", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    receiver.mode = { kind: "status", status: 401 };

    const summary = await runDelivery();

    expect(summary.discarded).toBe(1);
    const [row] = await pendingRows();
    expect(row!.state).toBe("discarded");
    expect(row!.last_error_code).toBe("capture_status_401");
  });

  it("keeps domain state untouched when the destination is unreachable", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    env.REPORTING_POSTHOG_HOST = "http://127.0.0.1:9";

    const summary = await runDelivery();

    expect(summary.failed).toBe(1);
    expect(receiver.requests).toHaveLength(0);
  });
});

describe("sensitive canaries never reach the destination", () => {
  it("keeps workspace names, emails, content and credentials out of the payload", async () => {
    await setPreferences(true, true);
    const canaryStack = [
      "Error: failed to publish 'Quarterly launch teaser' to @acme-channels",
      "    at publish (workers/automation/src/distribution.ts:42:7)",
      "    at fetch (https://graph.facebook.test/v19/posts?access_token=canary-token)",
      "    at auth (workers/api/src/better-auth.ts:12:1) alpha@meltiply.local password=canary-password",
    ].join("\n");
    await request("/installation/reporting/diagnostics", "owner", {
      body: {
        category: "unhandled_exception",
        error_name: "Error",
        error_stack: canaryStack,
        operation: "publish",
      },
    });
    const captured = await nextCapture();
    const serialized = JSON.stringify(captured.body);

    for (const canary of [
      "Quarterly launch teaser",
      "acme-channels",
      "alpha@meltiply.local",
      "canary-token",
      "canary-password",
      "graph.facebook.test",
    ]) {
      expect(serialized, canary).not.toContain(canary);
    }
    expect(serialized).toContain("stacktrace");
    expect(serialized).not.toContain("distribution.ts");
    expect(serialized).not.toContain("publishDistribution");
  });
});

describe("consent-interval fencing over real HTTP", () => {
  async function enqueueDiagnostic() {
    return withReporting((reporting) =>
      reporting.enqueueDiagnostic({
        category: "request_failure",
        error: { name: "TypeError" },
        handled: true,
        occurredAt: new Date().toISOString(),
        operation: "publish",
      }),
    );
  }

  it("never sends a row claimed before a withdrawal after re-enabling", async () => {
    await setPreferences(false, true);
    expect(await enqueueDiagnostic()).toBe("queued");
    const firstIntervalRow = (await pendingRows())[0]!;
    expect(firstIntervalRow.state).toBe("pending");

    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports
       SET state = 'leased', attempts = attempts + 1,
           lease_token = gen_random_uuid(),
           lease_expires_at = now() + INTERVAL '120 seconds'`,
    );

    const withdrawn = await setPreferences(false, false);
    expect(withdrawn.status).toBe(200);
    const reenabled = await setPreferences(false, true);
    expect(reenabled.status).toBe(200);

    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports
       SET state = 'pending', lease_token = NULL, lease_expires_at = NULL,
           available_at = now() - INTERVAL '1 second'`,
    );
    const summary = await runDelivery();
    expect(summary.delivered).toBe(0);
    expect(receiver.requests).toHaveLength(0);
    const [row] = await pendingRows();
    expect(row!.state).toBe("discarded");
    expect(row!.last_error_code).toBe("stale_interval");

    await request("/installation/reporting/diagnostics", "owner", {
      body: {
        category: "request_failure",
        error_name: "TypeError",
        operation: "publish",
      },
    });
    const captured = await nextCapture();
    expect(captured.body.event).toBe("$exception");
    expect(receiver.requests).toHaveLength(1);
  });

  it("discards a claimed row whose category was withdrawn", async () => {
    await setPreferences(false, true);
    expect(await enqueueDiagnostic()).toBe("queued");
    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports
       SET state = 'leased', attempts = attempts + 1,
           lease_token = gen_random_uuid(),
           lease_expires_at = now() + INTERVAL '120 seconds'`,
    );
    await setPreferences(false, false);
    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports
       SET state = 'pending', lease_token = NULL, lease_expires_at = NULL,
           available_at = now() - INTERVAL '1 second'`,
    );

    const summary = await runDelivery();

    expect(summary.delivered).toBe(0);
    expect(receiver.requests).toHaveLength(0);
    expect((await pendingRows())[0]!.state).toBe("discarded");
  });

  it("admits a same-hour failure from the re-enabled interval", async () => {
    await setPreferences(false, true);
    expect(await enqueueDiagnostic()).toBe("queued");
    await setPreferences(false, false);
    await setPreferences(false, true);

    expect(await enqueueDiagnostic()).toBe("queued");

    const summary = await runDelivery();
    expect(summary.delivered).toBe(1);
    const captured = await nextCapture();
    expect(captured.body.event).toBe("$exception");
    const rows = await pendingRows();
    expect(rows.map((row) => row.state).sort()).toEqual(["discarded", "sent"]);
  });
});

describe("delivery-lease recovery over real HTTP", () => {
  it("reclaims an expired lease with the frozen event identity", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    const [claimed] = await pendingRows();
    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports
       SET state = 'leased', attempts = 1, lease_token = gen_random_uuid(),
           lease_expires_at = now() - INTERVAL '1 second'`,
    );

    const summary = await runDelivery();

    expect(summary.delivered).toBe(1);
    const captured = receiver.requests.at(-1)!;
    expect(captured.body.uuid).toBe(claimed!.event_uuid);
    const [after] = await pendingRows();
    expect(after!.state).toBe("sent");
    expect(after!.event_uuid).toBe(claimed!.event_uuid);
    expect(after!.event_timestamp).toEqual(claimed!.event_timestamp);
  });
});

describe("terminal payload retention over real HTTP", () => {
  it("prunes the delivered payload and keeps the identity from being replayed", async () => {
    await setPreferences(true, false);
    await enqueueUsage();
    const [before] = await pendingRows();
    await runDelivery();
    expect(receiver.requests).toHaveLength(1);

    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports SET updated_at = now() - INTERVAL '2 hours'`,
    );
    await runDelivery();

    const remaining = await systemPoolFor(databaseOf(env)).query(
      "SELECT id, payload FROM reporting_pending_reports",
    );
    expect(remaining.rows).toHaveLength(0);
    const receipts = await systemPoolFor(databaseOf(env)).query<{ state: string }>(
      "SELECT state FROM reporting_delivery_receipts WHERE logical_id LIKE $1",
      [`%:2026-01-02`],
    );
    expect(receipts.rows).toEqual([{ state: "sent" }]);

    expect(await enqueueUsage()).toBe("skipped");
    expect(receiver.requests).toHaveLength(1);
    expect(before!.event_uuid).toBeDefined();
  });

  it("keeps the feedback delivery state after its payload is pruned", async () => {
    await request("/installation/reporting/feedback", "owner", {
      body: { discovery_source: "github" },
    });
    await runDelivery();
    await systemPoolFor(databaseOf(env)).query(
      `UPDATE reporting_pending_reports SET updated_at = now() - INTERVAL '2 hours'`,
    );
    await runDelivery();

    const read = await request("/installation/reporting/feedback", "owner");
    expect((await read.json<FeedbackBody>()).delivery_status).toBe("delivered");
  });
});

describe("concurrent first attribution submission over real HTTP", () => {
  it("converges on one answer and one outbound event", async () => {
    const [first, second] = await Promise.all([
      request("/installation/reporting/feedback", "owner", {
        body: { discovery_source: "github" },
      }),
      request("/installation/reporting/feedback", "owner", {
        body: { discovery_source: "search_engine" },
      }),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstBody = await first.json<FeedbackBody>();
    const secondBody = await second.json<FeedbackBody>();
    expect(firstBody.submitted_at).toBe(secondBody.submitted_at);
    expect(firstBody.discovery_source).toBe(secondBody.discovery_source);
    expect(firstBody.delivery_status).toBe("pending");

    await runDelivery();
    expect(receiver.requests).toHaveLength(1);
    const attribution = await systemPoolFor(databaseOf(env)).query(
      "SELECT id FROM reporting_attribution_responses",
    );
    expect(attribution.rows).toHaveLength(1);
  });
});

describe("disclosure-version enforcement over real HTTP", () => {
  it("fails closed on a null, stale, or unknown category disclosure version", async () => {
    await setPreferences(false, true);
    for (const version of [null, 7]) {
      await systemPoolFor(databaseOf(env)).query(
        "UPDATE reporting_preferences SET diagnostics_disclosure_version = $1",
        [version],
      );

      const policy = await readPolicy();
      expect(policy.categories.diagnostics).toMatchObject({
        effective: false,
        reason: "preference_unavailable",
        requested: true,
      });

      const response = await request("/installation/reporting/diagnostics", "owner", {
        body: { category: "request_failure", error_name: "TypeError", operation: "publish" },
      });
      expect(await response.json()).toEqual({ accepted: false, reason: "category_disabled" });
      expect(receiver.requests).toHaveLength(0);
      expect(await pendingRows()).toHaveLength(0);
    }

    expect((await readPolicy()).categories.diagnostics.effective).toBe(false);
    await setPreferences(false, false);
    await setPreferences(false, true);
    expect((await readPolicy()).categories.diagnostics.effective).toBe(true);
  });

  it("preserves the unchanged category's decision metadata", async () => {
    await setPreferences(true, false);
    await systemPoolFor(databaseOf(env)).query(
      "UPDATE reporting_preferences SET usage_disclosure_version = 3, usage_decided_at = $1",
      ["2026-01-01T00:00:00.000Z"],
    );

    await setPreferences(true, true);

    const stored = await systemPoolFor(databaseOf(env)).query<{
      usage_decided_at: Date;
      usage_disclosure_version: number;
    }>("SELECT usage_disclosure_version, usage_decided_at FROM reporting_preferences WHERE id");
    expect(stored.rows[0]!.usage_disclosure_version).toBe(3);
    expect(new Date(stored.rows[0]!.usage_decided_at).toISOString()).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    const policy = await readPolicy();
    expect(policy.categories.usage.effective).toBe(false);
    expect(policy.categories.diagnostics.effective).toBe(true);
  });
});
