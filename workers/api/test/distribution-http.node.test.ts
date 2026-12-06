import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import { Effect, Predicate } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApiApp, type ApiDependencies } from "../src/app";
import type { CoreApiService } from "../src/core-types";
import { fakeBrandProfileService, fakeCoreService, fakeEnv } from "../test-support/fakes";

type Schemas = components["schemas"];

const organizationId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000011";
const brandProfileId = "00000000-0000-4000-8000-000000000111";
const postId = "00000000-0000-4000-8000-000000000501";
const accountId = "00000000-0000-4000-8000-000000000401";
const distributionId = "00000000-0000-4000-8000-000000000301";

const claims: SessionClaims = {
  organizationId,
  organizationRole: "admin",
  subject: "subject-alpha",
  userId,
};

const env = fakeEnv({
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  ENVIRONMENT: "test",
});

const distribution: Schemas["Distribution"] = {
  attempt_count: 0,
  brand_profile_id: brandProfileId,
  created_at: "2026-02-01T00:00:00.000Z",
  description_override: null,
  failure: null,
  hashtags: [],
  id: distributionId,
  last_attempt_at: null,
  next_attempt_at: null,
  org_id: organizationId,
  platform: "threads",
  platform_account_id: accountId,
  platform_post_id: null,
  platform_url: null,
  post_id: postId,
  publication: null,
  published_at: null,
  scheduled_at: "2026-03-01T00:00:00.000Z",
  status: "scheduled",
  title_override: null,
  updated_at: "2026-02-01T00:00:00.000Z",
};

function recording<Name extends keyof CoreApiService>(
  _name: Name,
  implementation: () => ReturnType<CoreApiService[Name]>,
) {
  const calls: Parameters<CoreApiService[Name]>[] = [];
  const call = (...args: Parameters<CoreApiService[Name]>) => {
    calls.push(args);
    return implementation();
  };
  return Object.assign(call, { calls });
}

const unexpected = () => Effect.die(new Error("unexpected core service call"));

function app(dependencies: Partial<ApiDependencies> = {}) {
  return createApiApp({
    brandProfileService: fakeBrandProfileService(),
    coreService: fakeCoreService(),
    resolveActor: async () => ({
      authUserId: claims.subject,
      claims,
      displayName: "Alpha",
      email: "alpha@example.test",
      isInstallationOwner: false,
      role: "admin",
      userId,
      workspace: { id: organizationId, name: "Alpha", slug: "alpha" },
    }),
    verifyJwtToken: async () => ({
      email: "alpha@example.test",
      name: "Alpha",
      subject: claims.subject,
    }),
    ...dependencies,
  });
}

interface Call {
  body?: unknown;
  headers?: Record<string, string>;
  key?: string | null;
  method?: string;
  path: string;
  service?: Partial<CoreApiService>;
}

async function send({ body, headers, key = "key-1", method = "GET", path, service }: Call) {
  const response = await app({
    coreService: fakeCoreService({
      calendar: unexpected,
      cancelDistribution: unexpected,
      getDistribution: unexpected,
      listDistributions: unexpected,
      retryDistribution: unexpected,
      updateDistribution: unexpected,
      ...service,
    }),
  }).request(
    path,
    {
      body: body === undefined || Predicate.isString(body) ? body : JSON.stringify(body),
      headers: {
        Authorization: "Bearer test-only.jwt",
        "X-Request-ID": "request-1",
        ...(key === null || method === "GET" ? {} : { "Idempotency-Key": key }),
        ...headers,
      },
      method,
    },
    env,
  );
  return { headers: response.headers, status: response.status, text: await response.text() };
}

const envelope = (code: string, message: string) =>
  `{"error":{"code":"${code}","details":[],"issues":[],"message":"${message}","request_id":"request-1","retryable":false}}`;

const unknownField = "The request contains an unknown field.";
const badId = "distribution_id must be a valid UUID.";
const noKey = envelope(
  "idempotency_key_required",
  "A non-empty Idempotency-Key of at most 200 characters is required.",
);
const path = `/api/v1/distributions/${distributionId}`;
const inboundTrace = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
const traceIdOf = (traceparent: string | undefined) => traceparent?.split("-")[1];
const empty = { has_more: false, limit: 20, offset: 0 };

describe("Distributions HTTP contract", () => {
  describe("listDistributions", () => {
    const list = "/api/v1/distributions";

    it("applies pagination defaults and no filters", async () => {
      const listDistributions = recording("listDistributions", () =>
        Effect.succeed({ ...empty, distributions: [distribution] }),
      );
      const response = await send({ path: list, service: { listDistributions } });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual({ ...empty, distributions: [distribution] });
      expect(listDistributions.calls).toEqual([[env, claims, { limit: 20, offset: 0 }]]);
    });

    it("forwards every filter and ignores empty values", async () => {
      const listDistributions = recording("listDistributions", () =>
        Effect.succeed({ ...empty, distributions: [] }),
      );
      const query = [
        "status=failed",
        "platform=tiktok",
        `post_id=${postId}`,
        `brand_profile_id=${brandProfileId}`,
        "start=2025-01-01T00:00:00Z",
        "end=2026-12-31T00:00:00%2B01:00",
        "limit=100",
        "offset=1000000",
      ].join("&");
      await send({ path: `${list}?${query}`, service: { listDistributions } });
      await send({
        path: `${list}?status=&platform=&post_id=&brand_profile_id=&start=&end=&limit=&offset=`,
        service: { listDistributions },
      });
      expect(listDistributions.calls).toEqual([
        [
          env,
          claims,
          {
            brandProfileId,
            end: new Date("2026-12-30T23:00:00.000Z"),
            limit: 100,
            offset: 1_000_000,
            platform: "tiktok",
            postId,
            start: new Date("2025-01-01T00:00:00.000Z"),
            status: "failed",
          },
        ],
        [env, claims, { limit: 20, offset: 0 }],
      ]);
    });

    it.each<[string, string, string, string]>([
      [
        "a malformed start",
        "start=yesterday",
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
      ["a malformed end", "end=2026-02-30", "invalid_request", "end must be an RFC3339 timestamp."],
      [
        "a reversed range",
        "start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z",
        "invalid_range",
        "end must be at or after start.",
      ],
      ["an unknown status", "status=sent", "invalid_request", "status is invalid."],
      ["a malformed post", "post_id=nope", "invalid_request", "post_id must be a valid UUID."],
      [
        "a malformed Brand Profile",
        "brand_profile_id=nope",
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      ["a zero limit", "limit=0", "invalid_request", "limit must be between 1 and 100."],
      ["a text offset", "offset=x", "invalid_request", "offset must be an integer."],
      [
        "an unsupported platform",
        "platform=myspace",
        "invalid_request",
        "The platform is not supported.",
      ],
      [
        "a range fault before a status fault",
        "start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z&status=sent",
        "invalid_range",
        "end must be at or after start.",
      ],
      [
        "a timestamp fault before a range fault",
        "start=nope&end=2026-01-01T00:00:00Z&status=sent",
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
      [
        "a status fault before pagination faults",
        "status=sent&post_id=nope&limit=x",
        "invalid_request",
        "status is invalid.",
      ],
      [
        "a Brand Profile fault before pagination faults",
        "brand_profile_id=nope&limit=x",
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      [
        "pagination faults before a platform fault",
        "platform=myspace&offset=x",
        "invalid_request",
        "offset must be an integer.",
      ],
    ])("rejects %s", async (_name, query, code, message) => {
      const listDistributions = recording("listDistributions", () =>
        Effect.die(new Error("unexpected")),
      );
      const response = await send({ path: `${list}?${query}`, service: { listDistributions } });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(listDistributions.calls).toEqual([]);
    });
  });

  describe("getDistribution", () => {
    it("returns the Distribution with an entity tag and honors conditional reads", async () => {
      const getDistribution = recording("getDistribution", () => Effect.succeed(distribution));
      const first = await send({ path, service: { getDistribution } });
      const etag = first.headers.get("ETag");
      expect(first.status).toBe(200);
      expect(JSON.parse(first.text)).toEqual(distribution);
      const second = await send({
        headers: { "If-None-Match": etag ?? "" },
        path,
        service: { getDistribution },
      });
      expect({ status: second.status, text: second.text }).toEqual({ status: 304, text: "" });
      expect(getDistribution.calls[0]).toEqual([env, claims, distributionId]);
    });

    it("rejects a malformed id", async () => {
      const response = await send({ path: "/api/v1/distributions/nope" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", badId),
      });
    });
  });

  describe("updateScheduledDistribution", () => {
    it("maps the patch in legacy key order and parses the timestamp", async () => {
      const updateDistribution = recording("updateDistribution", () =>
        Effect.succeed({ replayed: false as const, value: distribution }),
      );
      const response = await send({
        body: {
          hashtags: ["a", "#b c"],
          description_override: null,
          title_override: "Title",
          scheduled_at: "2026-03-01T10:30:00+02:00",
        },
        headers: { traceparent: inboundTrace },
        key: "patch-1",
        method: "PATCH",
        path,
        service: { updateDistribution },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      expect(JSON.parse(response.text)).toEqual(distribution);
      const [, , id, patch, key, traceparent] = updateDistribution.calls[0]!;
      expect([id, key]).toEqual([distributionId, "patch-1"]);
      expect(traceIdOf(traceparent)).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
      expect(JSON.stringify(patch)).toBe(
        JSON.stringify({
          scheduledAt: new Date("2026-03-01T08:30:00.000Z"),
          titleOverride: "Title",
          descriptionOverride: null,
          hashtags: ["a", "#b c"],
        }),
      );
    });

    it("forwards an empty patch and loose overrides to the service", async () => {
      const updateDistribution = recording("updateDistribution", () =>
        Effect.succeed({ replayed: true as const, value: distribution }),
      );
      const empty = await send({
        body: {},
        method: "PATCH",
        path,
        service: { updateDistribution },
      });
      const loose = await send({
        body: {
          description_override: "d".repeat(6_000),
          hashtags: Array.from({ length: 40 }, () => "#dup"),
          title_override: "t".repeat(400),
        },
        method: "PATCH",
        path,
        service: { updateDistribution },
      });
      expect([empty.status, loose.status]).toEqual([200, 200]);
      expect(empty.headers.get("Idempotency-Replayed")).toBe("true");
      expect(updateDistribution.calls[0]?.[3]).toEqual({});
      expect(updateDistribution.calls[1]?.[3]).toMatchObject({
        descriptionOverride: "d".repeat(6_000),
        titleOverride: "t".repeat(400),
      });
    });

    it.each<[string, string, unknown, string, string]>([
      ["a malformed id", "/api/v1/distributions/nope", {}, "invalid_request", badId],
      [
        "a body that is not JSON",
        path,
        "{",
        "invalid_request",
        "The request body must be valid JSON.",
      ],
      ["an unknown field", path, { status: "cancelled" }, "validation_error", unknownField],
      [
        "a null time",
        path,
        { scheduled_at: null },
        "validation_error",
        "scheduled_at must be an RFC3339 timestamp.",
      ],
      [
        "a time without an offset",
        path,
        { scheduled_at: "2026-03-01 10:30" },
        "validation_error",
        "scheduled_at must be an RFC3339 timestamp.",
      ],
      [
        "a numeric title",
        path,
        { title_override: 3 },
        "validation_error",
        "title_override must be a string or null.",
      ],
      [
        "a numeric description",
        path,
        { description_override: 3 },
        "validation_error",
        "description_override must be a string or null.",
      ],
      [
        "hashtags that are not a list",
        path,
        { hashtags: "a" },
        "validation_error",
        "hashtags must be an array of strings.",
      ],
      [
        "null hashtags",
        path,
        { hashtags: null },
        "validation_error",
        "hashtags must be an array of strings.",
      ],
      [
        "the time before the overrides",
        path,
        { hashtags: 1, scheduled_at: 1, title_override: 1 },
        "validation_error",
        "scheduled_at must be an RFC3339 timestamp.",
      ],
      [
        "the title before the hashtags",
        path,
        { hashtags: 1, title_override: 1 },
        "validation_error",
        "title_override must be a string or null.",
      ],
    ])("rejects %s", async (_name, target, body, code, message) => {
      const updateDistribution = recording("updateDistribution", () =>
        Effect.die(new Error("unexpected")),
      );
      const response = await send({
        body,
        method: "PATCH",
        path: target,
        service: { updateDistribution },
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(updateDistribution.calls).toEqual([]);
    });

    it("validates the body before requiring a key", async () => {
      const faulty = await send({ body: { hashtags: 1 }, key: null, method: "PATCH", path });
      const unkeyed = await send({ body: {}, key: null, method: "PATCH", path });
      expect(faulty.text).toBe(
        envelope("validation_error", "hashtags must be an array of strings."),
      );
      expect(unkeyed.text).toBe(noKey);
    });
  });

  describe("cancelDistribution", () => {
    it("answers 202 with the Distribution while work is in flight", async () => {
      const cancelDistribution = recording("cancelDistribution", () =>
        Effect.succeed({ replayed: false as const, status: 202 as const, value: distribution }),
      );
      const response = await send({
        headers: { traceparent: inboundTrace },
        key: "cancel-1",
        method: "DELETE",
        path,
        service: { cancelDistribution },
      });
      expect(response.status).toBe(202);
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      expect(JSON.parse(response.text)).toEqual(distribution);
      const [, , id, key, requestId, traceparent] = cancelDistribution.calls[0]!;
      expect([id, key, requestId]).toEqual([distributionId, "cancel-1", "request-1"]);
      expect(traceIdOf(traceparent)).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    });

    it("answers 204 without a body for scheduled work and flags replays", async () => {
      const first = await send({
        method: "DELETE",
        path,
        service: {
          cancelDistribution: () => Effect.succeed({ replayed: false, status: 204 as const }),
        },
      });
      const replay = await send({
        method: "DELETE",
        path,
        service: {
          cancelDistribution: () => Effect.succeed({ replayed: true, status: 204 as const }),
        },
      });
      expect({ status: first.status, text: first.text }).toEqual({ status: 204, text: "" });
      expect(first.headers.get("Idempotency-Replayed")).toBeNull();
      expect({ status: replay.status, text: replay.text }).toEqual({ status: 204, text: "" });
      expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    });

    it("replays a stored 202", async () => {
      const response = await send({
        method: "DELETE",
        path,
        service: {
          cancelDistribution: () =>
            Effect.succeed({ replayed: true as const, status: 202 as const, value: distribution }),
        },
      });
      expect(response.status).toBe(202);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
    });

    it("rejects a malformed id and a missing key without reading a body", async () => {
      const malformed = await send({
        body: "{",
        method: "DELETE",
        path: "/api/v1/distributions/x",
      });
      const unkeyed = await send({ key: null, method: "DELETE", path });
      expect(malformed.text).toBe(envelope("invalid_request", badId));
      expect(unkeyed.text).toBe(noKey);
    });
  });

  describe("retryDistribution", () => {
    it("queues the retry", async () => {
      const retryDistribution = recording("retryDistribution", () =>
        Effect.succeed({ replayed: true as const, value: distribution }),
      );
      const response = await send({
        headers: { traceparent: inboundTrace },
        key: "retry-1",
        method: "POST",
        path: `${path}/retry`,
        service: { retryDistribution },
      });
      expect(response.status).toBe(202);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
      expect(JSON.parse(response.text)).toEqual(distribution);
      const [, , id, key, requestId, traceparent] = retryDistribution.calls[0]!;
      expect([id, key, requestId]).toEqual([distributionId, "retry-1", "request-1"]);
      expect(traceIdOf(traceparent)).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    });

    it("rejects a malformed id and a missing key", async () => {
      const malformed = await send({ method: "POST", path: "/api/v1/distributions/x/retry" });
      const unkeyed = await send({ key: null, method: "POST", path: `${path}/retry` });
      expect(malformed.text).toBe(envelope("invalid_request", badId));
      expect(unkeyed.text).toBe(noKey);
    });
  });

  describe("broadcast", () => {
    it("rejects a malformed id on read and end", async () => {
      const read = await send({ path: "/api/v1/distributions/x/broadcast" });
      const end = await send({ method: "POST", path: "/api/v1/distributions/x/broadcast/end" });
      expect([read.status, read.text]).toEqual([400, envelope("invalid_request", badId)]);
      expect([end.status, end.text]).toEqual([400, envelope("invalid_request", badId)]);
    });

    it("requires an idempotency key to end a broadcast", async () => {
      const response = await send({
        key: null,
        method: "POST",
        path: `${path}/broadcast/end`,
      });
      expect([response.status, response.text]).toEqual([400, noKey]);
    });
  });

  describe("listCalendarEvents", () => {
    const calendar = "/api/v1/calendar";
    const range = "start=2026-01-01T00:00:00Z&end=2026-01-31T00:00:00Z";
    const event: Schemas["CalendarEvent"] = {
      brand_profile_id: brandProfileId,
      id: distributionId,
      platform: "threads",
      platform_account_id: accountId,
      post_id: postId,
      post_title: "Launch",
      published_at: null,
      scheduled_at: "2026-01-02T00:00:00.000Z",
      status: "scheduled",
      updated_at: "2026-01-01T00:00:00.000Z",
    };

    it("wraps events and applies the default limit", async () => {
      const calendarService = recording("calendar", () => Effect.succeed([event]));
      const response = await send({
        path: `${calendar}?${range}`,
        service: { calendar: calendarService },
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual({ events: [event] });
      expect(calendarService.calls).toEqual([
        [
          env,
          claims,
          new Date("2026-01-01T00:00:00Z"),
          new Date("2026-01-31T00:00:00Z"),
          500,
          undefined,
        ],
      ]);
    });

    it("accepts the maximum span, limit, and a Brand Profile filter", async () => {
      const calendarService = recording("calendar", () => Effect.succeed([]));
      const response = await send({
        path: `${calendar}?start=2026-01-01T00:00:00Z&end=2026-03-05T00:00:00Z&limit=1000&brand_profile_id=${brandProfileId}`,
        service: { calendar: calendarService },
      });
      expect(response.status).toBe(200);
      expect(calendarService.calls[0]?.slice(4)).toEqual([1_000, brandProfileId]);
    });

    it.each<[string, string, string, string]>([
      ["no range", "", "invalid_request", "start must be an RFC3339 timestamp."],
      [
        "an empty start",
        `start=&end=2026-01-31T00:00:00Z`,
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
      [
        "no end",
        "start=2026-01-01T00:00:00Z",
        "invalid_request",
        "end must be an RFC3339 timestamp.",
      ],
      [
        "a malformed end",
        "start=2026-01-01T00:00:00Z&end=soon",
        "invalid_request",
        "end must be an RFC3339 timestamp.",
      ],
      [
        "a reversed range",
        "start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z",
        "invalid_range",
        "end must be at or after start.",
      ],
      [
        "a range over 63 days",
        "start=2026-01-01T00:00:00Z&end=2026-03-05T00:00:01Z",
        "invalid_range",
        "The requested range cannot exceed 63 days.",
      ],
      ["a zero limit", `${range}&limit=0`, "invalid_request", "limit must be between 1 and 1000."],
      [
        "a limit over 1000",
        `${range}&limit=1001`,
        "invalid_request",
        "limit must be between 1 and 1000.",
      ],
      ["a text limit", `${range}&limit=x`, "invalid_request", "limit must be an integer."],
      [
        "a malformed Brand Profile",
        `${range}&brand_profile_id=nope`,
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      [
        "a range fault before a limit fault",
        "start=2026-02-01T00:00:00Z&end=2026-01-01T00:00:00Z&limit=x",
        "invalid_range",
        "end must be at or after start.",
      ],
      [
        "a limit fault before a Brand Profile fault",
        `${range}&limit=x&brand_profile_id=nope`,
        "invalid_request",
        "limit must be an integer.",
      ],
    ])("rejects %s", async (_name, query, code, message) => {
      const calendarService = recording("calendar", () => Effect.die(new Error("unexpected")));
      const response = await send({
        path: `${calendar}?${query}`,
        service: { calendar: calendarService },
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(calendarService.calls).toEqual([]);
    });
  });
});
