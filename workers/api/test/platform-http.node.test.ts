import type { SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import { PLATFORM_IDS } from "@meltiply/domain";
import { ProviderRegistry } from "@meltiply/providers";
import { Effect, Predicate } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import { createApiApp, type ApiDependencies } from "../src/app";
import { oauthStateRoutingKey } from "../src/core-routes";
import type { ApiRuntimeEnv } from "../src/bindings";
import type { OAuthStatePromiseStub } from "../src/oauth-state-client";
import {
  fakeBrandProfileService,
  fakeCoreService,
  fakeEnv,
  fakeExecutionContext,
  fakeOAuthStateNamespace,
} from "../test-support/fakes";

type Schemas = components["schemas"];

const organizationId = "00000000-0000-4000-8000-000000000001";
const brandProfileId = "00000000-0000-4000-8000-000000000111";
const accountId = "00000000-0000-4000-8000-000000000401";
const userId = "00000000-0000-4000-8000-000000000011";

const claims: SessionClaims = {
  organizationId,
  organizationRole: "admin",
  subject: "subject-alpha",
  userId,
};

const capabilities: Schemas["PlatformCapability"][] = PLATFORM_IDS.map((platform) => ({
  accepted_mime_types: ["image/jpeg"],
  analytics: false,
  asset_types: ["image"],
  comments: false,
  connect_available: platform === "threads",
  max_caption_length: 500,
  max_file_size: null,
  max_hashtags: null,
  max_media_count: 20,
  max_video_duration_sec: null,
  min_media_count: 0,
  multi_asset_types: ["image"],
  notes: [],
  platform,
  publish: true,
  reply: false,
}));

const account: Schemas["PlatformAccount"] = {
  avatar_url: null,
  brand_profile_id: brandProfileId,
  capabilities: capabilities[0]!,
  connection_status: "connected",
  created_at: "2026-02-01T00:00:00.000Z",
  display_name: "Alpha",
  id: accountId,
  last_synced_at: null,
  org_id: organizationId,
  platform: "tiktok",
  platform_user_id: "creator-1",
  rate_limit_budget: { percent_used: 10, remaining: 90, resets_at: null },
  scopes: ["publish"],
  token_expires_at: null,
  updated_at: "2026-02-01T00:00:00.000Z",
  username: "alpha",
};

const requirements = {
  commentAllowed: true,
  creatorAvatarUrl: undefined,
  creatorDisplayName: "Creator",
  creatorUsername: "creator",
  duetAllowed: false,
  maxVideoDurationSeconds: 180,
  platform: "tiktok" as const,
  privacyLevels: ["SELF_ONLY" as const],
  stitchAllowed: true,
};

const env = fakeEnv({
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  ENVIRONMENT: "test",
});

function recorded<Args extends unknown[], Result>(implementation: (...args: Args) => Result) {
  const calls: Args[] = [];
  const call = (...args: Args): Result => {
    calls.push(args);
    return implementation(...args);
  };
  return Object.assign(call, { calls });
}

const envelope = (code: string, message: string, retryable = false) =>
  `{"error":{"code":"${code}","details":[],"issues":[],"message":"${message}","request_id":"request-1","retryable":${retryable}}}`;

const selectionMissing = "The OAuth account selection does not exist or has expired.";
const unknownField = "The request contains an unknown field.";
const accountRule = "account_id must be a non-empty string under 255 characters.";

function app(dependencies: Partial<ApiDependencies> = {}) {
  return createApiApp({
    brandProfileService: fakeBrandProfileService(),
    coreService: fakeCoreService({ platformCapabilities: () => capabilities }),
    providerRegistry: new ProviderRegistry(),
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
  authenticated?: boolean;
  body?: unknown;
  dependencies?: Partial<ApiDependencies>;
  env?: ApiRuntimeEnv;
  headers?: Record<string, string>;
  key?: string | null;
  method?: string;
  path: string;
}

async function send({
  authenticated = true,
  body,
  dependencies,
  env: bindings = env,
  headers,
  key = "key-1",
  method = "GET",
  path,
}: Call) {
  const response = await app(dependencies).request(
    path,
    {
      body: body === undefined || Predicate.isString(body) ? body : JSON.stringify(body),
      headers: {
        ...(authenticated ? { Authorization: "Bearer test-only.jwt" } : {}),
        "X-Request-ID": "request-1",
        ...(key === null || method === "GET" ? {} : { "Idempotency-Key": key }),
        ...headers,
      },
      method,
    },
    bindings,
  );
  return {
    headers: response.headers,
    status: response.status,
    text: await response.text(),
  };
}

function stateEnv(stub: Partial<OAuthStatePromiseStub>): ApiRuntimeEnv {
  return { ...env, OAUTH_STATE: fakeOAuthStateNamespace(stub) };
}

const selectionPath = (selectionId: string) => `/api/v1/oauth-selections/${selectionId}`;
const ownSelection = async () =>
  `${await oauthStateRoutingKey(organizationId)}.nonce-of-sufficient-length`;

describe("Platform and Channel HTTP contract", () => {
  describe("capabilities", () => {
    it("returns every capability row", async () => {
      const response = await send({ path: "/api/v1/platforms/capabilities" });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual({ capabilities });
    });

    it("requires authentication", async () => {
      const response = await send({ authenticated: false, path: "/api/v1/platforms/capabilities" });
      expect(response.status).toBe(401);
    });
  });

  describe("account listing", () => {
    it.each<[string, string | undefined]>([
      ["", undefined],
      ["?brand_profile_id=", undefined],
      [`?brand_profile_id=${brandProfileId}`, brandProfileId],
      ["?org_id=attacker-org&limit=5", undefined],
      [`?brand_profile_id=${brandProfileId}&brand_profile_id=nope`, brandProfileId],
    ])("lists accounts for query %j", async (query, expected) => {
      const listPlatformAccounts = recorded(() => Effect.succeed([account]));
      const response = await send({
        dependencies: {
          coreService: fakeCoreService({ listPlatformAccounts }),
        },
        path: `/api/v1/platforms${query}`,
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual({ accounts: [account] });
      expect(listPlatformAccounts.calls).toEqual([[env, claims, expected]]);
    });

    it("rejects a malformed Brand Profile filter", async () => {
      const response = await send({ path: "/api/v1/platforms?brand_profile_id=nope" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "brand_profile_id must be a valid UUID."),
      });
    });
  });

  describe("publishing requirements", () => {
    const path = `/api/v1/platforms/${accountId}/publishing-requirements`;

    it("returns the normalized body and keeps the read alive in the background", async () => {
      const waitUntil = recorded((_promise: Promise<unknown>) => undefined);
      const publicationRequirements = recorded(() => Effect.succeed(requirements));
      const response = await app({ publicationRequirements }).request(
        path,
        { headers: { Authorization: "Bearer test-only.jwt", "X-Request-ID": "request-1" } },
        env,
        fakeExecutionContext({ waitUntil }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        comment_allowed: true,
        creator: { avatar_url: null, display_name: "Creator", username: "creator" },
        duet_allowed: false,
        max_video_duration_sec: 180,
        platform: "tiktok",
        privacy_levels: ["SELF_ONLY"],
        stitch_allowed: true,
      });
      expect(waitUntil.calls).toHaveLength(1);
      expect(publicationRequirements.calls).toEqual([
        [env, claims, accountId, "request-1", expect.any(ProviderRegistry)],
      ]);
    });

    it("rejects a malformed account id", async () => {
      const response = await send({
        path: "/api/v1/platforms/nope/publishing-requirements",
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "account_id must be a valid UUID."),
      });
    });

    it.each([
      [404, "not_found", "The account does not exist."],
      [409, "invalid_state", "The account needs to reconnect."],
      [422, "unsupported_capability", "Publishing requirements are unavailable."],
    ])("passes through %i service failures", async (status, code, message) => {
      const response = await send({
        dependencies: {
          publicationRequirements: () => Effect.fail(new CoreApiError(status, code, message)),
        },
        path,
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status,
        text: `{"error":{"code":"${code}","details":[],"issues":[],"message":"${message}","request_id":"request-1","retryable":false}}`,
      });
    });
  });

  describe("connect", () => {
    it("rejects an unsupported platform", async () => {
      const response = await send({ path: "/api/v1/platforms/myspace/connect" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "The platform is not supported."),
      });
    });

    it("rejects a platform without connect capability", async () => {
      const response = await send({ path: "/api/v1/platforms/tiktok/connect" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 422,
        text: envelope("unsupported_capability", "tiktok connection is not available."),
      });
    });

    it("reports an unconfigured provider as unavailable", async () => {
      const response = await send({ path: "/api/v1/platforms/threads/connect" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 503,
        text: envelope("provider_unavailable", "threads OAuth is not configured.", true),
      });
    });

    describe("with a configured provider", () => {
      const registry = new ProviderRegistry();
      registry.register("threads", {
        authorizationUrl: ({ redirectUri, state }) =>
          `https://provider.example/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`,
        capability: { ...capabilities[4]!, publish: false },
        exchangeAuthorizationCode: async () => {
          throw new Error("unused");
        },
        transferModes: [],
      });
      const create = recorded(async () => undefined);
      const bindings = stateEnv({ create });

      it("redirects with 307 for navigation requests", async () => {
        const response = await send({
          dependencies: { providerRegistry: registry },
          env: bindings,
          path: "/api/v1/platforms/threads/connect",
        });
        expect(response.status).toBe(307);
        expect(new URL(response.headers.get("Location")!).origin).toBe("https://provider.example");
      });

      it("returns the authorization URL as JSON for JSON clients", async () => {
        const response = await send({
          dependencies: { providerRegistry: registry },
          env: bindings,
          headers: { Accept: "application/json" },
          path: "/api/v1/platforms/threads/connect",
        });
        expect(response.status).toBe(200);
        expect(JSON.parse(response.text)).toEqual({
          authorization_url: expect.stringMatching(/^https:\/\/provider\.example\/authorize\?/),
        });
      });
    });
  });

  describe("callback", () => {
    const path = (query: string) => `/api/v1/platforms/threads/callback${query}`;
    const redirectTo = (outcome: string) =>
      `http://localhost:3000/channels?oauth=${outcome}&provider=threads`;

    it.each([
      ["no query", ""],
      ["empty state", "?state="],
      ["short state", "?state=short&code=provider-code"],
      ["whitespace-padded short state", `?state=${encodeURIComponent("  short  ")}&code=x`],
      ["state without a routing key", `?state=${"a".repeat(40)}&code=x`],
    ])("redirects to state_invalid for %s without touching state storage", async (_name, query) => {
      const getByName = recorded(() => ({ consume: async () => null }));
      const response = await send({
        authenticated: false,
        env: { ...env, OAUTH_STATE: fakeOAuthStateNamespace(getByName) },
        path: path(query),
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(redirectTo("state_invalid"));
      expect(getByName.calls).toEqual([]);
    });

    it("rejects an unsupported platform before reading the query", async () => {
      const response = await send({
        authenticated: false,
        path: "/api/v1/platforms/myspace/callback?state=short",
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "The platform is not supported."),
      });
    });

    it("needs neither credentials nor a workspace header", async () => {
      const consume = recorded(async () => null);
      const response = await send({
        authenticated: false,
        env: stateEnv({ consume }),
        path: path(`?state=${"A".repeat(22)}.0123456789012345&code=provider-code`),
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe(redirectTo("state_invalid"));
      expect(consume.calls).toHaveLength(1);
    });

    it("ignores provider parameters outside the contract", async () => {
      const consume = recorded(async () => null);
      const response = await send({
        authenticated: false,
        env: stateEnv({ consume }),
        path: path(
          `?state=${"A".repeat(22)}.0123456789012345&iss=https://x&scope=a&session_state=b`,
        ),
      });
      expect(response.status).toBe(302);
      expect(consume.calls).toHaveLength(1);
    });

    it("reports a missing application URL as unavailable", async () => {
      const response = await send({
        authenticated: false,
        env: fakeEnv({ ENVIRONMENT: "test" }),
        path: path("?state=short"),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 503,
        text: envelope("service_unavailable", "The frontend redirect target is unavailable.", true),
      });
    });
  });

  describe("OAuth selection reads", () => {
    it.each([
      ["too short", "short"],
      ["too long", "a".repeat(257)],
      ["blank after trimming", "%20".repeat(20)],
    ])("returns 404 for an id that is %s", async (_name, selectionId) => {
      const getSelection = recorded(async () => null);
      const response = await send({
        env: stateEnv({ getSelection }),
        path: selectionPath(selectionId),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 404,
        text: envelope("not_found", selectionMissing),
      });
      expect(getSelection.calls).toEqual([]);
    });

    it("returns 404 when the selection belongs to another workspace", async () => {
      const getSelection = recorded(async () => null);
      const response = await send({
        env: stateEnv({ getSelection }),
        path: selectionPath(`${"F".repeat(22)}.nonce-of-sufficient-length`),
      });
      expect(response.status).toBe(404);
      expect(getSelection.calls).toEqual([]);
    });

    it("returns the stored selection unchanged", async () => {
      const routingKey = await oauthStateRoutingKey(organizationId);
      const selectionId = `${routingKey}.nonce-of-sufficient-length`;
      const selection = {
        accounts: [{ avatar_url: null, display_name: "Page", id: "page-1", username: null }],
        expires_at: "2026-10-12T12:00:00.000Z",
        id: selectionId,
        platform: "facebook" as const,
      };
      const getSelection = recorded(async () => selection);
      const response = await send({
        env: stateEnv({ getSelection }),
        path: selectionPath(selectionId),
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text)).toEqual(selection);
      expect(getSelection.calls).toEqual([[selectionId, { organizationId, userId }]]);
    });
  });

  describe("OAuth selection confirmation", () => {
    const validBody = { account_id: "page-1", brand_profile_id: brandProfileId };
    const confirmPath = (selectionId: string) => `${selectionPath(selectionId)}/confirm`;

    it.each<[string, unknown, string, string]>([
      ["unknown field", { ...validBody, extra: 1 }, "validation_error", unknownField],
      [
        "missing account_id",
        { brand_profile_id: brandProfileId },
        "validation_error",
        "account_id must be a string.",
      ],
      [
        "numeric account_id",
        { ...validBody, account_id: 7 },
        "validation_error",
        "account_id must be a string.",
      ],
      [
        "missing brand_profile_id",
        { account_id: "page-1" },
        "validation_error",
        "brand_profile_id must be a string.",
      ],
      [
        "numeric brand_profile_id",
        { ...validBody, brand_profile_id: 7 },
        "validation_error",
        "brand_profile_id must be a string.",
      ],
      ["array body", [], "invalid_request", "The request body must be valid JSON."],
      ["text body", "nope", "invalid_request", "The request body must be valid JSON."],
      ["empty body", "", "invalid_request", "The request body must be valid JSON."],
    ])("rejects %s", async (_name, body, code, message) => {
      const response = await send({
        body,
        method: "POST",
        path: confirmPath(await ownSelection()),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(code, message),
      });
    });

    it.each<[string, unknown, string]>([
      ["blank account_id", { ...validBody, account_id: "   " }, accountRule],
      ["oversized account_id", { ...validBody, account_id: "x".repeat(256) }, accountRule],
      [
        "malformed brand_profile_id",
        { ...validBody, brand_profile_id: "nope" },
        "brand_profile_id must be a valid UUID.",
      ],
    ])("rejects %s as a validation error", async (_name, body, message) => {
      const response = await send({
        body,
        method: "POST",
        path: confirmPath(await ownSelection()),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("validation_error", message),
      });
    });

    it("accepts an account id of exactly 255 characters", async () => {
      const claimSelection = recorded(async () => ({ status: "replayed" as const }));
      const response = await send({
        body: { ...validBody, account_id: "x".repeat(255) },
        dependencies: {
          brandProfileService: fakeBrandProfileService({
            getBrandProfile: () => Effect.succeed({ deleted_at: null } as Schemas["BrandProfile"]),
          }),
        },
        env: stateEnv({ claimSelection }),
        method: "POST",
        path: confirmPath(await ownSelection()),
      });
      expect(response.status).toBe(204);
    });

    it("validates the body before resolving the selection and reading the key", async () => {
      const response = await send({
        body: { ...validBody, extra: 1 },
        key: null,
        method: "POST",
        path: confirmPath("short"),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("validation_error", unknownField),
      });
    });

    it("requires an idempotency key", async () => {
      const response = await send({
        body: validBody,
        key: null,
        method: "POST",
        path: confirmPath(await ownSelection()),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope(
          "idempotency_key_required",
          "A non-empty Idempotency-Key of at most 200 characters is required.",
        ),
      });
    });

    it("returns 404 for an unusable selection id", async () => {
      const response = await send({
        body: validBody,
        method: "POST",
        path: confirmPath("short"),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 404,
        text: envelope("not_found", selectionMissing),
      });
    });

    it("trims the chosen account id before claiming the selection", async () => {
      const routingKey = await oauthStateRoutingKey(organizationId);
      const selectionId = `${routingKey}.nonce-of-sufficient-length`;
      const claimSelection = recorded(async () => ({ status: "replayed" as const }));
      const response = await send({
        body: { account_id: "  page-1  ", brand_profile_id: brandProfileId },
        dependencies: {
          brandProfileService: fakeBrandProfileService({
            getBrandProfile: () => Effect.succeed({ deleted_at: null } as Schemas["BrandProfile"]),
          }),
        },
        env: stateEnv({ claimSelection }),
        key: "confirm-1",
        method: "POST",
        path: confirmPath(selectionId),
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("Idempotency-Replayed")).toBe("true");
      expect(claimSelection.calls).toEqual([
        [selectionId, "page-1", { brandProfileId, organizationId, userId }, "confirm-1"],
      ]);
    });

    it("refuses a deleted Brand Profile", async () => {
      const routingKey = await oauthStateRoutingKey(organizationId);
      const response = await send({
        body: validBody,
        dependencies: {
          brandProfileService: fakeBrandProfileService({
            getBrandProfile: () =>
              Effect.succeed({ deleted_at: "2026-01-01T00:00:00Z" } as Schemas["BrandProfile"]),
          }),
        },
        method: "POST",
        path: confirmPath(`${routingKey}.nonce-of-sufficient-length`),
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 409,
        text: envelope(
          "brand_profile_deleted",
          "The brand profile is deleted and cannot accept new data.",
        ),
      });
    });
  });

  describe("OAuth selection cancellation", () => {
    it("requires an idempotency key", async () => {
      const response = await send({
        key: null,
        method: "DELETE",
        path: selectionPath(await ownSelection()),
      });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.text).error.code).toBe("idempotency_key_required");
    });

    it("returns 404 for an unusable selection id", async () => {
      const response = await send({ method: "DELETE", path: selectionPath("short") });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 404,
        text: envelope("not_found", selectionMissing),
      });
    });

    it.each([
      [{ status: "cancelled" as const }, 204, ""],
      [{ status: "not_found" as const }, 404, envelope("not_found", selectionMissing)],
      [
        { message: "A claim is active.", status: "conflict" as const },
        409,
        envelope("invalid_state", "A claim is active."),
      ],
    ])("maps %j to %i", async (result, status, text) => {
      const routingKey = await oauthStateRoutingKey(organizationId);
      const cancelSelection = recorded(async () => result);
      const selectionId = `${routingKey}.nonce-of-sufficient-length`;
      const response = await send({
        env: stateEnv({ cancelSelection }),
        method: "DELETE",
        path: selectionPath(selectionId),
      });
      expect({ status: response.status, text: response.text }).toEqual({ status, text });
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      expect(cancelSelection.calls).toEqual([[selectionId, { organizationId, userId }]]);
    });
  });

  describe("disconnect", () => {
    const path = `/api/v1/platforms/${accountId}`;

    it("rejects a malformed account id", async () => {
      const response = await send({ method: "DELETE", path: "/api/v1/platforms/nope" });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 400,
        text: envelope("invalid_request", "account_id must be a valid UUID."),
      });
    });

    it("requires an idempotency key", async () => {
      const response = await send({ key: null, method: "DELETE", path });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.text).error.code).toBe("idempotency_key_required");
    });

    it.each([true, false])("returns 204 with replayed=%s and ignores a body", async (replayed) => {
      const disconnectPlatform = recorded(() => Effect.succeed({ replayed, value: undefined }));
      const response = await send({
        body: "not json",
        dependencies: {
          coreService: fakeCoreService({ disconnectPlatform }),
          revokeOAuthConnection: () => Effect.void,
        },
        key: "disconnect-1",
        method: "DELETE",
        path,
      });
      expect({ status: response.status, text: response.text }).toEqual({ status: 204, text: "" });
      expect(response.headers.get("Idempotency-Replayed")).toBe(replayed ? "true" : null);
      expect(disconnectPlatform.calls).toEqual([[env, claims, accountId, "disconnect-1"]]);
    });

    it("passes through a conflict from the service", async () => {
      const response = await send({
        dependencies: {
          coreService: fakeCoreService({
            disconnectPlatform: () =>
              Effect.fail(new CoreApiError(409, "idempotency_conflict", "Key reused.")),
          }),
          revokeOAuthConnection: () => Effect.void,
        },
        method: "DELETE",
        path,
      });
      expect({ status: response.status, text: response.text }).toEqual({
        status: 409,
        text: envelope("idempotency_conflict", "Key reused."),
      });
    });
  });
});
