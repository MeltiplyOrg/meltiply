import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import { Effect, Predicate } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { createApiApp, type ApiDependencies } from "../src/app";
import type { PostApiService } from "../src/post-types";
import { fakeBrandProfileService, fakeCoreService, fakeEnv } from "../test-support/fakes";

type Schemas = components["schemas"];

const organizationId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000011";
const brandProfileId = "00000000-0000-4000-8000-000000000111";
const postId = "00000000-0000-4000-8000-000000000501";
const accountId = "00000000-0000-4000-8000-000000000401";
const assetId = "00000000-0000-4000-8000-000000000701";
const otherAssetId = "00000000-0000-4000-8000-000000000702";
const queueId = "00000000-0000-4000-8000-000000000601";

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

const post: Schemas["Post"] = {
  analytics: null,
  attachments: [],
  brand_profile_id: brandProfileId,
  created_at: "2026-02-01T00:00:00.000Z",
  default_text: "Launch copy",
  distribution_analytics: [],
  distributions: [],
  id: postId,
  org_id: organizationId,
  queue_membership: null,
  revision: 3,
  status: "draft",
  targets: [],
  title: "",
  updated_at: "2026-02-01T00:00:00.000Z",
};

function recording<Name extends keyof PostApiService>(
  _name: Name,
  implementation: () => ReturnType<PostApiService[Name]>,
) {
  const calls: Parameters<PostApiService[Name]>[] = [];
  const call = (...args: Parameters<PostApiService[Name]>) => {
    calls.push(args);
    return implementation();
  };
  return Object.assign(call, { calls });
}

const unexpected = () => Effect.die(new Error("unexpected post service call"));

function postService(overrides: Partial<PostApiService> = {}): PostApiService {
  return {
    createPost: unexpected,
    deletePost: unexpected,
    getPost: unexpected,
    listPosts: unexpected,
    schedulePost: unexpected,
    updatePost: unexpected,
    ...overrides,
  };
}

const saved = () => Effect.succeed({ replayed: false as const, value: post });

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
  service?: Partial<PostApiService>;
}

async function send({ body, headers, key = "key-1", method = "GET", path, service }: Call) {
  const response = await app({ postService: postService(service) }).request(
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
const titleRule = "title must be a string of at most 200 characters.";
const textRule = "default_text must be a string of at most 10000 characters.";
const idsRule = "attachment_ids must be an array of valid UUIDs.";
const validProfile = { brand_profile_id: brandProfileId };

describe("Posts HTTP contract", () => {
  describe("listPosts", () => {
    const path = "/api/v1/posts";

    it("applies pagination defaults and no filters", async () => {
      const listPosts = recording("listPosts", () =>
        Effect.succeed({ has_more: false, limit: 20, offset: 0, posts: [post] }),
      );
      const response = await send({ path, service: { listPosts } });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual({
        has_more: false,
        limit: 20,
        offset: 0,
        posts: [post],
      });
      expect(listPosts.calls).toEqual([[env, claims, { limit: 20, offset: 0 }]]);
    });

    it("forwards every filter and treats empty pagination values as omitted", async () => {
      const listPosts = recording("listPosts", () =>
        Effect.succeed({ has_more: true, limit: 5, offset: 10, posts: [] }),
      );
      const query = [
        "status=active",
        `brand_profile_id=${brandProfileId}`,
        `queue_id=${queueId}`,
        "queue_assigned_from=2026-01-01T00:00:00Z",
        "queue_assigned_before=2026-01-08T00:00:00Z",
        "limit=5",
        "offset=10",
      ].join("&");
      await send({ path: `${path}?${query}`, service: { listPosts } });
      await send({
        path: `${path}?limit=&offset=&status=&brand_profile_id=`,
        service: { listPosts },
      });
      expect(listPosts.calls).toEqual([
        [
          env,
          claims,
          {
            brandProfileId,
            limit: 5,
            offset: 10,
            queueId,
            queueWindow: {
              end: new Date("2026-01-08T00:00:00Z"),
              start: new Date("2026-01-01T00:00:00Z"),
            },
            status: "active",
          },
        ],
        [env, claims, { limit: 20, offset: 0 }],
      ]);
    });

    it.each<[string, string, string, string]>([
      ["a status outside the enum", "status=published", "invalid_request", "status is invalid."],
      [
        "a malformed Brand Profile",
        "brand_profile_id=nope",
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      ["a malformed queue", "queue_id=nope", "invalid_request", "queue_id must be a valid UUID."],
      ["an empty queue", "queue_id=", "invalid_request", "queue_id must be a valid UUID."],
      [
        "a window without a queue",
        "queue_assigned_from=2026-01-01T00:00:00Z&queue_assigned_before=2026-01-02T00:00:00Z",
        "invalid_request",
        "Queue assignment windows require queue_id.",
      ],
      [
        "an empty window bound",
        `queue_id=${queueId}&queue_assigned_from=`,
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
      [
        "a window missing its end",
        `queue_id=${queueId}&queue_assigned_from=2026-01-01T00:00:00Z`,
        "invalid_request",
        "end must be an RFC3339 timestamp.",
      ],
      [
        "a window missing its start",
        `queue_id=${queueId}&queue_assigned_before=2026-01-01T00:00:00Z`,
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
      [
        "a malformed window start",
        `queue_id=${queueId}&queue_assigned_from=yesterday&queue_assigned_before=2026-01-01T00:00:00Z`,
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
      [
        "a reversed window",
        `queue_id=${queueId}&queue_assigned_from=2026-01-02T00:00:00Z&queue_assigned_before=2026-01-01T00:00:00Z`,
        "invalid_range",
        "end must be at or after start.",
      ],
      [
        "a window over 63 days",
        `queue_id=${queueId}&queue_assigned_from=2026-01-01T00:00:00Z&queue_assigned_before=2026-03-10T00:00:01Z`,
        "invalid_range",
        "The requested range cannot exceed 63 days.",
      ],
      ["a zero limit", "limit=0", "invalid_request", "limit must be between 1 and 100."],
      ["a huge limit", "limit=101", "invalid_request", "limit must be between 1 and 100."],
      ["a text limit", "limit=ten", "invalid_request", "limit must be an integer."],
      ["a negative offset", "offset=-1", "invalid_request", "offset must be an integer."],
      [
        "an offset above the maximum",
        "offset=1000001",
        "invalid_request",
        "offset must be between 0 and 1000000.",
      ],
      [
        "several faults, reporting the first checked",
        "limit=ten&offset=-1&brand_profile_id=nope&status=nope",
        "invalid_request",
        "status is invalid.",
      ],
      [
        "pagination faults after filter faults",
        "limit=ten&brand_profile_id=nope",
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      [
        "a bad window before bad pagination",
        `queue_id=${queueId}&queue_assigned_from=nope&queue_assigned_before=nope&limit=ten`,
        "invalid_request",
        "start must be an RFC3339 timestamp.",
      ],
    ])("rejects %s", async (_name, query, code, message) => {
      const listPosts = recording("listPosts", () => Effect.die(new Error("unexpected")));
      const response = await send({ path: `${path}?${query}`, service: { listPosts } });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(listPosts.calls).toEqual([]);
    });
  });

  describe("createPost", () => {
    const path = "/api/v1/posts";

    it("maps the composition in legacy key order and trims the title", async () => {
      const createPost = recording("createPost", saved);
      const response = await send({
        body: {
          attachment_ids: [assetId, otherAssetId],
          brand_profile_id: brandProfileId,
          default_text: "Hello <world>\n",
          targets: [
            {
              attachment_ids: null,
              description_override: "Long form",
              hashtags: ["launch"],
              platform_account_id: accountId,
              provider_options: { instagram: { post_type: "reel" } },
              signature: "Sent from Alpha",
              title_override: null,
            },
            { platform_account_id: accountId },
          ],
          title: "  Launch day  ",
        },
        key: "create-1",
        method: "POST",
        path,
        service: { createPost },
      });
      expect(response.status).toBe(201);
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      expect(JSON.parse(response.text)).toEqual(post);
      expect(createPost.calls).toHaveLength(1);
      const [, , input, key, requestId] = createPost.calls[0]!;
      expect(key).toBe("create-1");
      expect(requestId).toBe("request-1");
      expect(JSON.stringify(input)).toBe(
        JSON.stringify({
          attachmentIds: [assetId, otherAssetId],
          brandProfileId,
          defaultText: "Hello <world>\n",
          targets: [
            {
              attachmentIds: null,
              descriptionOverride: "Long form",
              hashtags: ["launch"],
              platformAccountId: accountId,
              providerOptions: { instagram: { postType: "reel" } },
              signature: "Sent from Alpha",
              titleOverride: null,
            },
            { platformAccountId: accountId, signature: null },
          ],
          title: "Launch day",
        }),
      );
    });

    it("treats a null attachment list as omitted", async () => {
      const createPost = recording("createPost", saved);
      const response = await send({
        body: { attachment_ids: null, brand_profile_id: brandProfileId, default_text: "Hi" },
        method: "POST",
        path,
        service: { createPost },
      });
      expect(response.status).toBe(201);
      expect(JSON.stringify(createPost.calls[0]?.[2])).toBe(
        JSON.stringify({ brandProfileId, defaultText: "Hi" }),
      );
    });

    it("reports a replayed save", async () => {
      const response = await send({
        body: { ...validProfile, default_text: "Hi" },
        method: "POST",
        path,
        service: { createPost: () => Effect.succeed({ replayed: true as const, value: post }) },
      });
      expect(response.status).toBe(201);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
    });

    it("keeps draft target overrides loose until scheduling", async () => {
      const createPost = recording("createPost", saved);
      const target = {
        description_override: "d".repeat(6_000),
        hashtags: Array.from({ length: 31 }, () => "#dup tag"),
        platform_account_id: accountId,
        signature: "s".repeat(1_000),
        title_override: "t".repeat(500),
      };
      const response = await send({
        body: { ...validProfile, default_text: "Hi", targets: [target, target] },
        method: "POST",
        path,
        service: { createPost },
      });
      expect(response.status).toBe(201);
      expect(createPost.calls[0]?.[2]).toMatchObject({
        targets: [
          { descriptionOverride: target.description_override, hashtags: target.hashtags },
          { titleOverride: target.title_override },
        ],
      });
    });

    it("measures text in code points but titles and signatures in UTF-16 units", async () => {
      const createPost = recording("createPost", saved);
      const fits = await send({
        body: { ...validProfile, default_text: "😀".repeat(10_000), title: "😀".repeat(100) },
        method: "POST",
        path,
        service: { createPost },
      });
      const wideTitle = await send({
        body: { ...validProfile, title: "😀".repeat(101) },
        method: "POST",
        path,
        service: { createPost },
      });
      const wideSignature = await send({
        body: {
          ...validProfile,
          targets: [{ platform_account_id: accountId, signature: "😀".repeat(501) }],
        },
        method: "POST",
        path,
        service: { createPost },
      });
      expect(fits.status).toBe(201);
      expect(wideTitle.text).toBe(envelope("validation_error", titleRule));
      expect(wideSignature.text).toBe(envelope("validation_error", "signature is too long."));
      expect(createPost.calls).toHaveLength(1);
    });

    it("accepts an explicit empty target list", async () => {
      const createPost = recording("createPost", saved);
      const response = await send({
        body: { ...validProfile, attachment_ids: [assetId], targets: [] },
        method: "POST",
        path,
        service: { createPost },
      });
      expect(response.status).toBe(201);
      expect(createPost.calls[0]?.[2]).toMatchObject({ targets: [] });
    });

    it.each<[string, unknown, string, string]>([
      ["a body that is not JSON", "{", "invalid_request", "The request body must be valid JSON."],
      ["an unknown field", { ...validProfile, extra: 1 }, "validation_error", unknownField],
      [
        "an unknown target field",
        { ...validProfile, targets: [{ platform_account_id: accountId, extra: 1 }] },
        "validation_error",
        unknownField,
      ],
      [
        "a missing Brand Profile",
        { default_text: "Hi" },
        "validation_error",
        "brand_profile_id must be a string.",
      ],
      [
        "a malformed Brand Profile",
        { brand_profile_id: "nope" },
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      ["numeric text", { ...validProfile, default_text: 42 }, "validation_error", textRule],
      [
        "text with control characters",
        { ...validProfile, default_text: "a\u0000b" },
        "validation_error",
        textRule,
      ],
      [
        "text over 10000 characters",
        { ...validProfile, default_text: "x".repeat(10_001) },
        "validation_error",
        textRule,
      ],
      [
        "a title over 200 characters",
        { ...validProfile, title: "x".repeat(201) },
        "validation_error",
        titleRule,
      ],
      ["a null title", { ...validProfile, title: null }, "validation_error", titleRule],
      [
        "a title with control characters",
        { ...validProfile, title: "a\u0007b" },
        "validation_error",
        titleRule,
      ],
      [
        "attachments that are not a list",
        { ...validProfile, attachment_ids: "nope" },
        "validation_error",
        idsRule,
      ],
      [
        "an attachment that is not a UUID",
        { ...validProfile, attachment_ids: ["nope"] },
        "validation_error",
        idsRule,
      ],
      [
        "a repeated attachment",
        { ...validProfile, attachment_ids: [assetId, assetId] },
        "validation_error",
        "attachment_ids must not repeat an asset.",
      ],
      [
        "targets that are not a list",
        { ...validProfile, targets: {} },
        "validation_error",
        "targets must be an array.",
      ],
      [
        "null targets",
        { ...validProfile, targets: null },
        "validation_error",
        "targets must be an array.",
      ],
      [
        "more than twenty targets before inspecting them",
        { ...validProfile, targets: Array.from({ length: 21 }, () => 1) },
        "validation_error",
        "targets must contain at most 20 entries.",
      ],
      [
        "a target that is not an object",
        { ...validProfile, targets: [1] },
        "validation_error",
        "Each target must be an object.",
      ],
      [
        "an array target",
        { ...validProfile, targets: [[]] },
        "validation_error",
        "Each target must be an object.",
      ],
      [
        "a target without an account",
        { ...validProfile, targets: [{}] },
        "validation_error",
        "platform_account_id must be a string.",
      ],
      [
        "a target with a malformed account",
        { ...validProfile, targets: [{ platform_account_id: "nope" }] },
        "invalid_request",
        "platform_account_id must be a valid UUID.",
      ],
      [
        "a numeric signature",
        { ...validProfile, targets: [{ platform_account_id: accountId, signature: 1 }] },
        "validation_error",
        "signature must be a string or null.",
      ],
      [
        "a signature over 1000 characters",
        {
          ...validProfile,
          targets: [{ platform_account_id: accountId, signature: "s".repeat(1_001) }],
        },
        "validation_error",
        "signature is too long.",
      ],
      [
        "a numeric title override",
        { ...validProfile, targets: [{ platform_account_id: accountId, title_override: 1 }] },
        "validation_error",
        "title_override must be a string or null.",
      ],
      [
        "a numeric description override",
        { ...validProfile, targets: [{ platform_account_id: accountId, description_override: 1 }] },
        "validation_error",
        "description_override must be a string or null.",
      ],
      [
        "hashtags that are not strings",
        { ...validProfile, targets: [{ platform_account_id: accountId, hashtags: [1] }] },
        "validation_error",
        "hashtags must be an array of strings.",
      ],
      [
        "null hashtags",
        { ...validProfile, targets: [{ platform_account_id: accountId, hashtags: null }] },
        "validation_error",
        "hashtags must be an array of strings.",
      ],
      [
        "an invalid attachment subset",
        { ...validProfile, targets: [{ platform_account_id: accountId, attachment_ids: ["x"] }] },
        "validation_error",
        idsRule,
      ],
      [
        "null provider options",
        { ...validProfile, targets: [{ platform_account_id: accountId, provider_options: null }] },
        "validation_error",
        "provider_options must be an object.",
      ],
      [
        "provider options for no platform",
        {
          ...validProfile,
          targets: [{ platform_account_id: accountId, provider_options: { nowhere: {} } }],
        },
        "validation_error",
        unknownField,
      ],
      [
        "the first faulty field of a target in validation order",
        {
          ...validProfile,
          targets: [{ platform_account_id: "nope", signature: 5, title_override: 5 }],
        },
        "validation_error",
        "signature must be a string or null.",
      ],
      [
        "a target fault before a title fault",
        { ...validProfile, targets: [{ platform_account_id: "nope" }], title: 5 },
        "invalid_request",
        "platform_account_id must be a valid UUID.",
      ],
      [
        "attachments before the Brand Profile",
        { attachment_ids: "nope", brand_profile_id: "nope" },
        "validation_error",
        idsRule,
      ],
    ])("rejects %s", async (_name, body, code, message) => {
      const createPost = recording("createPost", saved);
      const response = await send({ body, method: "POST", path, service: { createPost } });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(createPost.calls).toEqual([]);
    });

    it("requires an idempotency key after validating the body", async () => {
      const createPost = recording("createPost", saved);
      const missing = await send({
        body: validProfile,
        key: null,
        method: "POST",
        path,
        service: { createPost },
      });
      const faulty = await send({
        body: { brand_profile_id: "nope" },
        key: null,
        method: "POST",
        path,
        service: { createPost },
      });
      expect(missing.status).toBe(400);
      expect(missing.text).toBe(
        envelope(
          "idempotency_key_required",
          "A non-empty Idempotency-Key of at most 200 characters is required.",
        ),
      );
      expect(faulty.text).toBe(
        envelope("invalid_request", "brand_profile_id must be a valid UUID."),
      );
      expect(createPost.calls).toEqual([]);
    });
  });

  describe("getPost", () => {
    const path = `/api/v1/posts/${postId}`;

    it("returns the Post with an entity tag and honors conditional reads", async () => {
      const getPost = recording("getPost", () => Effect.succeed(post));
      const first = await send({ path, service: { getPost } });
      const etag = first.headers.get("ETag");
      expect(first.status).toBe(200);
      expect(JSON.parse(first.text)).toEqual(post);
      expect(etag).toBeTruthy();
      const second = await send({
        headers: { "If-None-Match": etag ?? "" },
        path,
        service: { getPost },
      });
      expect({ status: second.status, text: second.text }).toEqual({ status: 304, text: "" });
      expect(getPost.calls[0]).toEqual([env, claims, postId]);
    });

    it("rejects a malformed Post id", async () => {
      const response = await send({ path: "/api/v1/posts/nope" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "post_id must be a valid UUID."),
      });
    });
  });

  describe("updatePost", () => {
    const path = `/api/v1/posts/${postId}`;

    it("saves a body that names only the Brand Profile", async () => {
      const updatePost = recording("updatePost", () =>
        Effect.succeed({ replayed: false as const, value: post }),
      );
      const response = await send({
        body: validProfile,
        key: "update-1",
        method: "PATCH",
        path,
        service: { updatePost },
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual(post);
      expect(updatePost.calls).toHaveLength(1);
      const [, , id, input, key, requestId] = updatePost.calls[0]!;
      expect([id, key, requestId]).toEqual([postId, "update-1", "request-1"]);
      expect(JSON.stringify(input)).toBe(JSON.stringify({ brandProfileId }));
    });

    it("maps a full save in legacy key order and reports replays", async () => {
      const updatePost = recording("updatePost", () =>
        Effect.succeed({ replayed: true as const, value: post }),
      );
      const response = await send({
        body: {
          attachment_ids: [assetId],
          brand_profile_id: brandProfileId,
          default_text: "",
          targets: [],
          title: " Title ",
        },
        method: "PATCH",
        path,
        service: { updatePost },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
      expect(JSON.stringify(updatePost.calls[0]?.[3])).toBe(
        JSON.stringify({
          attachmentIds: [assetId],
          brandProfileId,
          defaultText: "",
          targets: [],
          title: "Title",
        }),
      );
    });

    it.each<[string, string, unknown, string, string]>([
      [
        "a malformed Post id",
        "/api/v1/posts/nope",
        validProfile,
        "invalid_request",
        "post_id must be a valid UUID.",
      ],
      [
        "an unknown field",
        path,
        { ...validProfile, status: "active" },
        "validation_error",
        unknownField,
      ],
      ["an empty object", path, {}, "validation_error", "brand_profile_id must be a string."],
      [
        "a long title",
        path,
        { ...validProfile, title: "x".repeat(201) },
        "validation_error",
        titleRule,
      ],
      [
        "a null attachment entry",
        path,
        { ...validProfile, attachment_ids: [null] },
        "validation_error",
        idsRule,
      ],
    ])("rejects %s", async (_name, target, body, code, message) => {
      const updatePost = recording("updatePost", () =>
        Effect.succeed({ replayed: false as const, value: post }),
      );
      const response = await send({ body, method: "PATCH", path: target, service: { updatePost } });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(updatePost.calls).toEqual([]);
    });

    it("checks the Post id before the body and the body before the key", async () => {
      const response = await send({
        body: "{",
        key: null,
        method: "PATCH",
        path: "/api/v1/posts/nope",
      });
      expect(response.text).toBe(envelope("invalid_request", "post_id must be a valid UUID."));
      const unkeyed = await send({ body: validProfile, key: null, method: "PATCH", path });
      expect(unkeyed.status).toBe(400);
      expect(JSON.parse(unkeyed.text).error.code).toBe("idempotency_key_required");
    });
  });

  describe("deletePost", () => {
    const path = `/api/v1/posts/${postId}`;

    it("deletes the addressed Post for the named Brand Profile", async () => {
      const deletePost = recording("deletePost", () =>
        Effect.succeed({ replayed: true as const, value: post }),
      );
      const response = await send({
        body: validProfile,
        key: "delete-1",
        method: "DELETE",
        path,
        service: { deletePost },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
      expect(deletePost.calls).toEqual([
        [env, claims, postId, { brandProfileId }, "delete-1", "request-1"],
      ]);
    });

    it.each<[string, unknown, string, string]>([
      ["a missing body", undefined, "invalid_request", "The request body must be valid JSON."],
      ["an unknown field", { ...validProfile, force: true }, "validation_error", unknownField],
      ["a missing Brand Profile", {}, "validation_error", "brand_profile_id must be a string."],
      [
        "a malformed Brand Profile",
        { brand_profile_id: 1 },
        "validation_error",
        "brand_profile_id must be a string.",
      ],
      [
        "a non-UUID Brand Profile",
        { brand_profile_id: "x" },
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
    ])("rejects %s", async (_name, body, code, message) => {
      const response = await send({ body, method: "DELETE", path });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
    });
  });

  describe("schedulePost", () => {
    const path = `/api/v1/posts/${postId}/schedule`;

    it("publishes now for an explicit null time", async () => {
      const schedulePost = recording("schedulePost", saved);
      const response = await send({
        body: { ...validProfile, scheduled_at: null },
        headers: { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" },
        key: "schedule-1",
        method: "POST",
        path,
        service: { schedulePost },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      const [, , id, input, key, correlation] = schedulePost.calls[0]!;
      expect([id, key, correlation?.requestId]).toEqual([postId, "schedule-1", "request-1"]);
      expect(correlation?.traceparent?.split("-")[1]).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
      expect(JSON.stringify(input)).toBe(JSON.stringify({ brandProfileId, scheduledAt: null }));
    });

    it("schedules a timestamp with replacement targets in legacy key order", async () => {
      const schedulePost = recording("schedulePost", () =>
        Effect.succeed({ replayed: true as const, value: post }),
      );
      const response = await send({
        body: {
          brand_profile_id: brandProfileId,
          scheduled_at: "2026-03-01T10:30:00+02:00",
          targets: [{ platform_account_id: accountId }],
        },
        method: "POST",
        path,
        service: { schedulePost },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
      expect(JSON.stringify(schedulePost.calls[0]?.[3])).toBe(
        JSON.stringify({
          brandProfileId,
          targets: [{ platformAccountId: accountId, signature: null }],
          scheduledAt: new Date("2026-03-01T08:30:00.000Z"),
        }),
      );
    });

    it("reserves a Queue slot", async () => {
      const schedulePost = recording("schedulePost", saved);
      const response = await send({
        body: { ...validProfile, queue_id: queueId },
        method: "POST",
        path,
        service: { schedulePost },
      });
      expect(response.status).toBe(200);
      expect(JSON.stringify(schedulePost.calls[0]?.[3])).toBe(
        JSON.stringify({ brandProfileId, queueId }),
      );
    });

    it("accepts an explicit empty target list", async () => {
      const schedulePost = recording("schedulePost", saved);
      const response = await send({
        body: { ...validProfile, scheduled_at: null, targets: [] },
        method: "POST",
        path,
        service: { schedulePost },
      });
      expect(response.status).toBe(200);
      expect(schedulePost.calls[0]?.[3]).toEqual({
        brandProfileId,
        scheduledAt: null,
        targets: [],
      });
    });

    it("keeps target overrides loose at the boundary", async () => {
      const schedulePost = recording("schedulePost", saved);
      const response = await send({
        body: {
          ...validProfile,
          scheduled_at: null,
          targets: [
            {
              hashtags: ["#a", "#a"],
              platform_account_id: accountId,
              title_override: "t".repeat(300),
            },
          ],
        },
        method: "POST",
        path,
        service: { schedulePost },
      });
      expect(response.status).toBe(200);
    });

    it.each<[string, unknown, string, string]>([
      [
        "neither a time nor a queue",
        validProfile,
        "validation_error",
        "Supply exactly one of scheduled_at or queue_id.",
      ],
      [
        "both a time and a queue",
        { ...validProfile, queue_id: queueId, scheduled_at: null },
        "validation_error",
        "Supply exactly one of scheduled_at or queue_id.",
      ],
      [
        "the exactly-one rule before field faults",
        { brand_profile_id: "nope" },
        "validation_error",
        "Supply exactly one of scheduled_at or queue_id.",
      ],
      [
        "an unknown field",
        { ...validProfile, scheduled_at: null, extra: 1 },
        "validation_error",
        unknownField,
      ],
      [
        "a malformed Brand Profile",
        { brand_profile_id: "nope", scheduled_at: null },
        "invalid_request",
        "brand_profile_id must be a valid UUID.",
      ],
      [
        "a numeric time",
        { ...validProfile, scheduled_at: 5 },
        "validation_error",
        "scheduled_at must be an RFC3339 timestamp.",
      ],
      [
        "a time without an offset",
        { ...validProfile, scheduled_at: "2026-03-01T10:30:00" },
        "validation_error",
        "scheduled_at must be an RFC3339 timestamp.",
      ],
      [
        "an impossible date",
        { ...validProfile, scheduled_at: "2026-13-45T10:30:00Z" },
        "validation_error",
        "scheduled_at must be an RFC3339 timestamp.",
      ],
      [
        "a null queue",
        { ...validProfile, queue_id: null },
        "validation_error",
        "queue_id must be a string.",
      ],
      [
        "a malformed queue",
        { ...validProfile, queue_id: "nope" },
        "invalid_request",
        "queue_id must be a valid UUID.",
      ],
      [
        "more than twenty targets",
        { ...validProfile, scheduled_at: null, targets: Array.from({ length: 21 }, () => ({})) },
        "validation_error",
        "targets must contain at most 20 entries.",
      ],
      [
        "targets before the time",
        { ...validProfile, scheduled_at: 5, targets: [1] },
        "validation_error",
        "Each target must be an object.",
      ],
    ])("rejects %s", async (_name, body, code, message) => {
      const schedulePost = recording("schedulePost", saved);
      const response = await send({ body, method: "POST", path, service: { schedulePost } });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
      expect(schedulePost.calls).toEqual([]);
    });
  });
});
