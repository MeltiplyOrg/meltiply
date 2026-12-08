import {
  createReportingServiceTest,
  type DiagnosticReportInput,
  type ReportingServiceShape,
} from "@meltiply/reporting";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApiApp } from "../src/app";
import type { ApiRuntimeEnv } from "../src/bindings";

const env = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  ENVIRONMENT: "test",
  REQUIRE_EMAIL_VERIFICATION: "false",
  TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  VERSION: "1.0.0-target.0",
} satisfies ApiRuntimeEnv;

function appFor(role: "admin" | "viewer", service: Partial<ReportingServiceShape> = {}) {
  return createApiApp({
    reportingServiceLayer: () => createReportingServiceTest(service),
    resolveActor: async () => ({
      authUserId: "auth_user_local_alpha",
      claims: {
        organizationId: "20000000-0000-4000-8000-000000000005",
        organizationRole: role,
        subject: "auth_user_local_alpha",
        userId: "10000000-0000-4000-8000-000000000001",
      },
      displayName: "Alpha Creator",
      email: "alpha@meltiply.local",
      isInstallationOwner: role === "admin",
      role,
      userId: "10000000-0000-4000-8000-000000000001",
      workspace: {
        id: "20000000-0000-4000-8000-000000000005",
        name: "Alpha workspace",
        slug: "alpha-workspace",
      },
    }),
    verifyJwtToken: async () => ({
      email: "alpha@meltiply.local",
      emailVerified: true,
      subject: "auth_user_local_alpha",
    }),
  });
}

function request(
  role: "admin" | "viewer",
  path: string,
  init: {
    body?: unknown;
    key?: string;
    method?: string;
    raw?: string;
    service?: Partial<ReportingServiceShape>;
  } = {},
) {
  const payload = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
  return appFor(role, init.service).request(
    `/api/v1${path}`,
    {
      headers: {
        Authorization: "Bearer test-only.jwt",
        "Content-Type": "application/json",
        ...(init.key === "" ? {} : { "Idempotency-Key": init.key ?? "reporting-route-test-key" }),
      },
      method: init.method ?? (payload === undefined ? "GET" : "POST"),
      ...(payload === undefined ? {} : { body: payload }),
    },
    env,
  );
}

describe("reporting route guards", () => {
  it("refuses a non-Owner reporting policy mutation with 403", async () => {
    const response = await request("viewer", "/installation/reporting", {
      body: { diagnostics: false, usage: true },
      method: "PUT",
    });

    expect(response.status).toEqual(403);
    expect(await response.json()).toMatchObject({
      error: { code: "installation_owner_required" },
    });
  });

  it.each([
    ["unknown field", { diagnostics: false, misuse: true, usage: true }],
    ["non-boolean choice", { diagnostics: false, usage: 1 }],
  ])("rejects reporting policy %s with 400", async (_example, body) => {
    const response = await request("admin", "/installation/reporting", { body, method: "PUT" });

    expect(response.status).toEqual(400);
  });

  it("rejects an out-of-vocabulary feedback answer with 400", async () => {
    const response = await request("admin", "/installation/reporting/feedback", {
      body: { discovery_source: "a blog post" },
    });

    expect(response.status).toEqual(400);
  });

  it.each([
    ["unknown category", { category: "quiet_failure", operation: "publish" }],
    ["unknown operation", { category: "request_failure", operation: "do everything" }],
    [
      "unknown platform",
      { category: "request_failure", operation: "publish", platform: "myspace" },
    ],
    [
      "unknown provider failure class",
      {
        category: "provider_failure",
        operation: "publish",
        provider_failure_class: "provider said no",
      },
    ],
  ])("rejects diagnostic ingestion with %s", async (_example, body) => {
    const response = await request("admin", "/installation/reporting/diagnostics", { body });

    expect(response.status).toEqual(400);
  });
});

describe("onboarding route guards", () => {
  it.each([
    { method: "GET", path: "/onboarding" },
    { method: "PATCH", path: "/onboarding" },
    { method: "POST", path: "/onboarding/complete" },
  ])("refuses a non-Owner $method $path with 403", async ({ method, path }) => {
    const response = await request("viewer", path, { method });

    expect(response.status).toEqual(403);
    expect(await response.json()).toMatchObject({
      error: { code: "installation_owner_required" },
    });
  });

  it.each([
    ["empty body", {}],
    ["completed step", { step: "completed" }],
    ["unknown field", { step: "ready", misuse: true }],
  ])("rejects invalid onboarding progress (%s) with 400", async (_example, body) => {
    const response = await request("admin", "/onboarding", { body, method: "PATCH" });

    expect(response.status).toEqual(400);
    expect(await response.json()).toMatchObject({ error: { code: "validation_error" } });
  });
});

const diagnosticPath = "/installation/reporting/diagnostics";
const failure = { category: "request_failure", operation: "publish" };

function diagnosticService() {
  const received: DiagnosticReportInput[] = [];
  const service = {
    enqueueDiagnostic: (input: DiagnosticReportInput) => {
      received.push(input);
      return Effect.succeed("queued" as const);
    },
  };
  return { received, service };
}

describe("diagnostic ingestion boundary", () => {
  it("accepts a report without an Idempotency-Key", async () => {
    const { received, service } = diagnosticService();

    const response = await request("viewer", diagnosticPath, { body: failure, key: "", service });

    expect(response.status).toEqual(202);
    expect(await response.json()).toEqual({ accepted: true, reason: "queued" });
    expect(received).toMatchObject([{ error: { name: "Error" }, handled: true }]);
  });

  it.each([
    ["a numeric name", { error_name: 42 }, "Error", undefined],
    ["a null name", { error_name: null }, "Error", undefined],
    ["an object stack", { error_stack: { a: 1 } }, "Error", undefined],
    ["a name past 80 characters", { error_name: "n".repeat(81) }, "n".repeat(81), undefined],
    ["a stack past 8192 characters", { error_stack: "s".repeat(8193) }, "Error", "s".repeat(8193)],
  ])("keeps the report lenient for %s", async (_example, extra, name, stack) => {
    const { received, service } = diagnosticService();

    const response = await request("admin", diagnosticPath, {
      body: { ...failure, ...extra },
      service,
    });

    expect(response.status).toEqual(202);
    expect(received).toMatchObject([{ error: { name, stack } }]);
  });

  it.each([
    ["a blank body", { raw: "" }, "category must be one of the documented diagnostic categories."],
    [
      "an empty object",
      { body: {} },
      "category must be one of the documented diagnostic categories.",
    ],
    [
      "the category before the operation",
      { body: { category: "x", operation: "y" } },
      "category must be one of the documented diagnostic categories.",
    ],
    [
      "the operation before the platform",
      { body: { category: "request_failure", operation: "y", platform: "z" } },
      "operation must be one of the documented operation categories.",
    ],
    [
      "the platform before the Provider class",
      { body: { ...failure, platform: "z", provider_failure_class: "y" } },
      "platform must be a supported Platform.",
    ],
    [
      "a null Provider class",
      { body: { ...failure, provider_failure_class: null } },
      "provider_failure_class must be one of the documented Provider classes.",
    ],
    [
      "an unknown field before the category",
      { body: { category: "x", extra: 1, operation: "y" } },
      "The request contains an unknown field.",
    ],
    ["a JSON array", { raw: "[1]" }, "The request body must be valid JSON."],
    ["a scalar", { raw: "5" }, "The request body must be valid JSON."],
  ])("rejects %s with the same message", async (_example, init, message) => {
    const { received, service } = diagnosticService();

    const response = await request("admin", diagnosticPath, { ...init, service });

    expect(response.status).toEqual(400);
    expect(await response.json()).toMatchObject({ error: { message } });
    expect(received).toEqual([]);
  });
});

describe("reporting mutation boundary", () => {
  it.each([
    ["/installation/reporting", "PUT", { diagnostics: true, usage: true }],
    ["/installation/reporting/feedback", "POST", { discovery_source: "github" }],
  ])(
    "requires a trimmed Idempotency-Key of 1 to 200 characters on %s",
    async (path, method, body) => {
      const problem = "A non-empty Idempotency-Key of at most 200 characters is required.";

      for (const key of [" ", "k".repeat(201)]) {
        const response = await request("admin", path, { body, key, method });

        expect(response.status).toEqual(400);
        expect(await response.json()).toMatchObject({
          error: { code: "idempotency_key_required", message: problem },
        });
      }
    },
  );

  it.each([
    ["/installation/reporting", "PUT", {}, "usage must be a boolean."],
    ["/installation/reporting", "PUT", { usage: true }, "diagnostics must be a boolean."],
    ["/installation/reporting", "PUT", { diagnostics: 1, usage: 2 }, "usage must be a boolean."],
    [
      "/installation/reporting/feedback",
      "POST",
      { discovery_source: null },
      "discovery_source must be one of the documented values.",
    ],
  ])("checks the body before the key on %s", async (path, method, body, message) => {
    const response = await request("admin", path, { body, key: "", method });

    expect(response.status).toEqual(400);
    expect(await response.json()).toMatchObject({ error: { code: "validation_error", message } });
  });

  it("reads a blank body as an empty object", async () => {
    const response = await request("admin", "/installation/reporting", { method: "PUT", raw: "" });

    expect(response.status).toEqual(400);
    expect(await response.json()).toMatchObject({ error: { message: "usage must be a boolean." } });
  });

  it("refuses a non-Owner before reading the body", async () => {
    const response = await request("viewer", "/installation/reporting/feedback", {
      body: { discovery_source: "x" },
      key: "",
    });

    expect(response.status).toEqual(403);
  });
});
