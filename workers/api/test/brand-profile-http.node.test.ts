import type { SessionClaims } from "@meltiply/auth";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ResolvedActor } from "../src/actor-types";
import { createApiApp } from "../src/app";
import { createBrandProfileService } from "../src/brand-profile-service";
import {
  FakeBrandProfileRepository,
  FakeBrandProfileStore,
} from "../src/repositories/fake-brand-profile-repository";
import { fakeCoreService, fakeEnv } from "../test-support/fakes";

vi.mock("../src/database", () => ({}));

const organizationId = "00000000-0000-4000-8000-000000000001";
const profileId = "00000000-0000-4000-8000-000000000111";
const unknownId = "00000000-0000-4000-8000-000000000999";
const collection = "/api/v1/brand-profiles";
const item = `${collection}/${profileId}`;
const missing = `${collection}/${unknownId}`;
const valid = { color: "#b91c1c", name: "Bravo" };

const userId = "00000000-0000-4000-8000-000000000011";

const claims: SessionClaims = {
  organizationId,
  organizationRole: "admin",
  subject: "subject-alpha",
  userId,
};

function app(role: ResolvedActor["role"], storedRole = role) {
  const store = new FakeBrandProfileStore(
    () => new Date("2026-02-01T00:00:00.000Z"),
    () => "00000000-0000-4000-8000-000000000222",
  );
  store.members.push({ organizationId, role: storedRole, subject: claims.subject });
  store.brandProfiles.push({
    color: "#b91c1c",
    created_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    description: null,
    id: profileId,
    name: "Alpha",
    org_id: organizationId,
    purge_at: null,
    updated_at: "2026-01-01T00:00:00.000Z",
  });
  return createApiApp({
    brandProfileService: createBrandProfileService({
      repository: () => new FakeBrandProfileRepository(store),
    }),
    coreService: fakeCoreService(),
    resolveActor: async () => ({
      authUserId: claims.subject,
      claims,
      displayName: "Alpha",
      email: "alpha@example.test",
      isInstallationOwner: false,
      role,
      userId,
      workspace: { id: organizationId, name: "Alpha", slug: "alpha" },
    }),
    verifyJwtToken: async () => ({
      email: "alpha@example.test",
      name: "Alpha",
      subject: claims.subject,
    }),
  });
}

interface Call {
  body?: unknown;
  key?: string | null;
  method: string;
  path: string;
  role?: ResolvedActor["role"];
  storedRole?: ResolvedActor["role"];
}

async function send({ body, key = "key-1", method, path, role = "admin", storedRole }: Call) {
  const response = await app(role, storedRole).request(
    path,
    {
      body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
      headers: {
        Authorization: "Bearer test-only.jwt",
        "X-Request-ID": "request-1",
        ...(key === null ? {} : { "Idempotency-Key": key }),
      },
      method,
    },
    fakeEnv({ ENVIRONMENT: "test" }),
  );
  return { status: response.status, text: await response.text() };
}

const envelope = (code: string, message: string) =>
  `{"error":{"code":"${code}","details":[],"issues":[],"message":"${message}","request_id":"request-1","retryable":false}}`;

const invalid = (message: string) => ({ status: 400, text: envelope("validation_error", message) });

const nameRule = "name must contain 1 to 100 non-control characters and cannot be blank.";
const descriptionRule =
  "description must contain 1 to 280 non-control characters and cannot be blank.";
const unknownField = "The request contains an unknown field.";
const emptyPatch = "At least one of name, description, or color must be provided.";

describe("Brand Profile request errors are byte-stable", () => {
  it.each<[unknown, string]>([
    [{ ...valid, extra: 1 }, unknownField],
    ['{"name":"a","color":"#b91c1c","__proto__":1}', unknownField],
    [{ extra: 1, name: 5 }, unknownField],
    [{}, "name must be a string."],
    [{ color: 5, name: 5 }, "name must be a string."],
    [{ ...valid, name: "" }, nameRule],
    [{ ...valid, name: "   " }, nameRule],
    [{ ...valid, name: "a\u0007" }, nameRule],
    [{ ...valid, name: "a".repeat(101) }, nameRule],
    [{ ...valid, description: 5 }, "description must be a string or null."],
    [{ ...valid, description: "" }, descriptionRule],
    [{ ...valid, description: "a".repeat(281) }, descriptionRule],
    [{ color: 5, description: 5, name: "a" }, "description must be a string or null."],
    [{ name: "a" }, "color must be a string."],
    [{ color: null, name: "a" }, "color must be a string."],
    [{ color: "#ffffff", name: "a" }, "color is invalid."],
  ])("rejects create body %j", async (body, message) => {
    await expect(send({ body, method: "POST", path: collection })).resolves.toEqual(
      invalid(message),
    );
  });

  it.each<[unknown, string]>([
    [{}, emptyPatch],
    [{ extra: 1 }, unknownField],
    [{ name: null }, "name must be a string."],
    [{ name: " " }, nameRule],
    [{ description: 5 }, "description must be a string or null."],
    [{ description: " " }, descriptionRule],
    [{ color: null }, "color must be a string."],
    [{ color: "red" }, "color is invalid."],
  ])("rejects update body %j", async (body, message) => {
    await expect(send({ body, method: "PATCH", path: item })).resolves.toEqual(invalid(message));
  });

  it.each(["{", "[]", "null", "5", ""])("rejects the unreadable body %j", async (body) => {
    const expected = {
      status: 400,
      text: envelope("invalid_request", "The request body must be valid JSON."),
    };
    await expect(send({ body, method: "POST", path: collection })).resolves.toEqual(expected);
    await expect(send({ body, method: "PATCH", path: item })).resolves.toEqual(expected);
  });

  it.each([
    ["GET", ""],
    ["PATCH", ""],
    ["DELETE", ""],
    ["POST", "/restore"],
  ])("rejects a malformed id before anything else on %s%s", async (method, suffix) => {
    await expect(
      send({
        body: method === "PATCH" ? "{" : undefined,
        key: null,
        method,
        path: `${collection}/nope${suffix}`,
      }),
    ).resolves.toEqual({
      status: 400,
      text: envelope("invalid_request", "profile_id must be a valid UUID."),
    });
  });

  it.each<[string, string, unknown]>([
    ["POST", collection, valid],
    ["PATCH", item, valid],
    ["DELETE", item, undefined],
    ["POST", `${item}/restore`, undefined],
  ])("requires an idempotency key on %s %s", async (method, path, body) => {
    await expect(send({ body, key: null, method, path })).resolves.toEqual({
      status: 400,
      text: envelope(
        "idempotency_key_required",
        "A non-empty Idempotency-Key of at most 200 characters is required.",
      ),
    });
  });

  it.each<[string, string, unknown]>([
    ["GET", missing, undefined],
    ["PATCH", missing, valid],
    ["DELETE", missing, undefined],
    ["POST", `${missing}/restore`, undefined],
  ])("reports an absent profile on %s %s", async (method, path, body) => {
    await expect(send({ body, method, path })).resolves.toEqual({
      status: 404,
      text: envelope("not_found", "The brand profile was not found."),
    });
  });

  it.each<[string, string, unknown]>([
    ["GET", `${collection}/deleted`, undefined],
    ["POST", collection, valid],
    ["PATCH", item, valid],
    ["DELETE", item, undefined],
    ["POST", `${item}/restore`, undefined],
  ])("forbids a non-admin membership on %s %s", async (method, path, body) => {
    await expect(send({ body, method, path, storedRole: "editor" })).resolves.toEqual({
      status: 403,
      text: envelope("workspace_admin_required", "The workspace admin role is required."),
    });
  });

  it("accepts a JSON body sent without a JSON content type", async () => {
    const response = await send({
      body: { ...valid, description: null },
      method: "POST",
      path: collection,
    });
    expect(response.status).toBe(201);
    expect(response.text).toBe(
      '{"color":"#b91c1c","created_at":"2026-02-01T00:00:00.000Z","deleted_at":null,"description":null,"id":"00000000-0000-4000-8000-000000000222","name":"Bravo","org_id":"00000000-0000-4000-8000-000000000001","purge_at":null,"updated_at":"2026-02-01T00:00:00.000Z"}',
    );
  });
});
