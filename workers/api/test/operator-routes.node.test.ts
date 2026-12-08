import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApiApp } from "../src/app";
import type { ApiRuntimeEnv } from "../src/bindings";
import type { OperatorReconciliationService } from "../src/operator-resolution";

const distributionId = "93000000-0000-4000-8000-000000000020";
const env = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  ENVIRONMENT: "test",
  OPERATOR_HOSTNAME: "ops.example.test",
  VERSION: "1.0.0-target.0",
} satisfies ApiRuntimeEnv;

const body = {
  confirm: `resolve ${distributionId} as published`,
  provider_post_id: "post-20",
  provider_url: "https://provider.example/posts/20",
  reason: "INC-200 confirmed the remote publication",
  resolution: "published",
};

interface Patch {
  body?: unknown;
  headers?: Record<string, string>;
  host?: string;
  id?: string;
  raw?: string;
}

type Case = [example: string, patch: Patch, status: number, code: string, message?: string];

function setup(replayed = false) {
  const verifiedTokens: string[] = [];
  const resolutions: unknown[][] = [];
  const service: OperatorReconciliationService = {
    resolveDistribution: (...args) => {
      resolutions.push(args);
      return Effect.succeed({
        auditId: "94000000-0000-4000-8000-000000000001",
        distributionId,
        replayed,
        status: "published" as const,
      });
    },
  };
  const app = createApiApp({
    operatorReconciliationService: service,
    verifyAccessToken: async (_env, token) => {
      verifiedTokens.push(token);
      return { email: "operator@example.test", subject: "access-user-1" };
    },
  });
  const request = (patch: Patch = {}) =>
    app.request(
      `https://${patch.host ?? "ops.example.test"}/operator/v1/distributions/${patch.id ?? distributionId}/reconciliation`,
      {
        body: patch.raw ?? JSON.stringify(patch.body ?? body),
        headers: {
          "Cf-Access-Jwt-Assertion": "signed-access-token",
          "Content-Type": "application/json",
          "Idempotency-Key": "operator-resolution-20",
          ...patch.headers,
        },
        method: "POST",
      },
      env,
    );
  return { request, resolutions, verifiedTokens };
}

describe("Access-protected operator reconciliation route", () => {
  it.each([
    ["missing Access assertion", { headers: { "Cf-Access-Jwt-Assertion": "" } }],
    ["public API hostname", { host: "api.example.test" }],
  ])("rejects %s with 403 before verification", async (_example, patch) => {
    const { request, resolutions, verifiedTokens } = setup();

    const response = await request(patch);

    expect(response.status).toEqual(403);
    expect(verifiedTokens).toEqual([]);
    expect(resolutions).toEqual([]);
  });

  it("verifies Access identity, forwards the strict resolution, and maps replay headers", async () => {
    const { request, resolutions, verifiedTokens } = setup(true);

    const response = await request();

    expect(response.status).toEqual(200);
    expect(response.headers.get("Idempotency-Replayed")).toEqual("true");
    expect(verifiedTokens).toEqual(["signed-access-token"]);
    expect(resolutions).toEqual([
      [
        env,
        { email: "operator@example.test", subject: "access-user-1" },
        distributionId,
        {
          failureCode: null,
          providerPostId: "post-20",
          providerUrl: "https://provider.example/posts/20",
          reason: "INC-200 confirmed the remote publication",
          resolution: "published",
          retryable: false,
        },
        "operator-resolution-20",
        expect.any(String),
      ],
    ]);
    expect(await response.json()).toEqual({
      audit_id: "94000000-0000-4000-8000-000000000001",
      distribution_id: distributionId,
      status: "published",
    });
  });

  it.each([
    ["mismatched confirmation", { body: { ...body, confirm: "resolve something else" } }],
    ["short idempotency key", { headers: { "Idempotency-Key": "short" } }],
    [
      "unsafe provider URL with query secret",
      { body: { ...body, provider_url: "https://provider.example/posts/20?token=secret" } },
    ],
    [
      "evidence for a different terminal state",
      {
        body: {
          ...body,
          confirm: `resolve ${distributionId} as failed`,
          failure_code: "provider_rejected",
          resolution: "failed",
        },
      },
    ],
  ])("rejects %s with 400 before invoking the service", async (_example, patch) => {
    const { request, resolutions } = setup();

    const response = await request(patch);

    expect(response.status).toEqual(400);
    expect(resolutions).toEqual([]);
  });
});

const failed = {
  confirm: `resolve ${distributionId} as failed`,
  failure_code: "provider_rejected",
  reason: "Provider rejected the post",
  resolution: "failed",
};
const invalid = "invalid_operator_resolution";
const confirmation = "operator_confirmation_required";

describe("operator reconciliation request boundary", () => {
  it.each<Case>([
    ["text/plain", { headers: { "Content-Type": "text/plain" } }, 415, "unsupported_media_type"],
    ["no content type", { headers: { "Content-Type": "" } }, 415, "unsupported_media_type"],
    [
      "content type before the body",
      { headers: { "Content-Type": "text/plain" }, raw: "{" },
      415,
      "unsupported_media_type",
    ],
    ["malformed JSON", { raw: "{" }, 400, invalid, "A JSON object is required."],
    ["a scalar body", { raw: "5" }, 400, invalid, "A JSON object is required."],
    ["null", { raw: "null" }, 400, invalid, "A JSON object is required."],
    ["an array body", { raw: "[]" }, 400, invalid, "A JSON object is required."],
    [
      "a malformed distribution id",
      { id: "not-a-uuid" },
      400,
      invalid,
      "A valid distribution and JSON resolution are required.",
    ],
    [
      "an unknown field before the resolution",
      { body: { ...body, extra: 1, resolution: "x" } },
      400,
      invalid,
      "The resolution contains an unsupported field.",
    ],
    [
      "an own __proto__ key",
      { raw: `{"__proto__": 1, "resolution": "published"}` },
      400,
      invalid,
      "The resolution contains an unsupported field.",
    ],
    [
      "an unknown resolution before the confirmation",
      { body: { ...body, confirm: "no", resolution: "x" } },
      400,
      invalid,
      "resolution must be published, delivered, failed, or cancelled.",
    ],
    [
      "a missing confirmation",
      { body: { ...body, confirm: undefined } },
      400,
      confirmation,
      "The exact distribution resolution confirmation is required.",
    ],
    [
      "the confirmation before the reason",
      { body: { ...body, confirm: "no", reason: "short" } },
      400,
      confirmation,
      "The exact distribution resolution confirmation is required.",
    ],
    [
      "the reason before the URL",
      { body: { ...body, provider_url: "http://x", reason: "short" } },
      400,
      invalid,
      "reason must contain between 8 and 500 characters.",
    ],
    [
      "the URL before the evidence",
      { body: { ...body, provider_post_id: undefined, provider_url: "http://x" } },
      400,
      invalid,
      "provider_url must be a bounded canonical HTTPS URL.",
    ],
    [
      "a published resolution without a Provider post",
      { body: { ...body, provider_post_id: undefined } },
      400,
      invalid,
      "The resolution evidence does not match its terminal state.",
    ],
    [
      "a retryable flag that is not boolean",
      { body: { ...failed, retryable: "yes" } },
      400,
      invalid,
      "The resolution evidence does not match its terminal state.",
    ],
    [
      "the body before the idempotency key",
      { body: { ...body, confirm: "no" }, headers: { "Idempotency-Key": "short" } },
      400,
      confirmation,
      "The exact distribution resolution confirmation is required.",
    ],
    [
      "a short idempotency key",
      { headers: { "Idempotency-Key": "short" } },
      400,
      "idempotency_key_required",
      "Idempotency-Key must contain 8 to 128 printable ASCII characters.",
    ],
    [
      "a non-ASCII idempotency key",
      { headers: { "Idempotency-Key": "clé-de-résolution" } },
      400,
      "idempotency_key_required",
      "Idempotency-Key must contain 8 to 128 printable ASCII characters.",
    ],
  ])("answers %s", async (_example, patch, status, code, message) => {
    const { request, resolutions } = setup();

    const response = await request(patch);

    expect(response.status).toEqual(status);
    expect(await response.json()).toMatchObject({
      error: { code, ...(message ? { message } : {}) },
    });
    expect(resolutions).toEqual([]);
  });

  it("normalizes the evidence before it reaches the service", async () => {
    const { request, resolutions } = setup();

    const response = await request({
      body: {
        ...failed,
        failure_code: " Provider_Rejected ",
        reason: "  Provider rejected it  ",
        retryable: true,
      },
    });

    expect(response.status).toEqual(200);
    expect(resolutions.map(([, , , input]) => input)).toEqual([
      {
        failureCode: "provider_rejected",
        providerPostId: null,
        providerUrl: null,
        reason: "Provider rejected it",
        resolution: "failed",
        retryable: true,
      },
    ]);
  });

  it("accepts a charset on the media type and a 128-character key", async () => {
    const { request } = setup();

    const response = await request({
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Idempotency-Key": "k".repeat(128),
      },
    });

    expect(response.status).toEqual(200);
  });
});
