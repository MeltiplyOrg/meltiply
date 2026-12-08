import { layerFor } from "../test-support/bindings";
import type { JwtIdentity, SessionClaims } from "@meltiply/auth";
import type { components } from "@meltiply/contracts/schema";
import { ActiveOrganizationRequiredError, DatabaseError } from "@meltiply/domain";
import {
  effectTracerLayer,
  registerNativeTracing,
  resetNativeTracingForTests,
} from "@meltiply/observability";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ResolvedActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import { CoreApiError } from "../src/api-errors";
import {
  createCurrentUserServiceLive,
  createCurrentUserServiceTest,
  CurrentUserService,
} from "../src/effect/services/current-user";
import type { ApiRuntimeEnv } from "../src/bindings";
import { fakeEnv } from "../test-support/fakes";
import { createNativeTracingRecorder } from "../test-support/native-tracing-recorder";

type UserProfile = components["schemas"]["UserProfile"];

const baseEnv = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  ENVIRONMENT: "test",
  VERSION: "1.0.0-target.0",
} satisfies ApiRuntimeEnv;
const bindingsLayer = layerFor(baseEnv);

const alphaActor: ResolvedActor = {
  authUserId: "auth_user_alpha",
  claims: {
    organizationId: "20000000-0000-4000-8000-000000000001",
    organizationRole: "admin",
    subject: "auth_user_alpha",
    userId: "10000000-0000-4000-8000-000000000001",
  },
  displayName: "Alpha Admin",
  email: "alpha@example.test",
  isInstallationOwner: false,
  role: "admin",
  userId: "10000000-0000-4000-8000-000000000001",
  workspace: {
    id: "20000000-0000-4000-8000-000000000001",
    name: "Alpha",
    slug: "alpha",
  },
};

const viewerActor: ResolvedActor = {
  authUserId: "auth_user_personal",
  claims: {
    organizationId: "20000000-0000-4000-8000-000000000011",
    organizationRole: "viewer",
    subject: "auth_user_personal",
    userId: "10000000-0000-4000-8000-000000000011",
  },
  displayName: "Personal Viewer",
  email: "personal@example.com",
  isInstallationOwner: false,
  role: "viewer",
  userId: "10000000-0000-4000-8000-000000000011",
  workspace: {
    id: "20000000-0000-4000-8000-000000000011",
    name: "Shared workspace",
    slug: "shared-workspace",
  },
};

function profileFor(actor: ResolvedActor): UserProfile {
  return {
    active_organization: {
      id: actor.workspace.id,
      name: actor.workspace.name,
      role: actor.role,
      slug: actor.workspace.slug,
    },
    avatar_url: null,
    created_at: "2026-09-12T12:00:00.000Z",
    display_name: actor.displayName,
    email: actor.email,
    id: actor.userId,
    is_installation_owner: actor.isInstallationOwner,
    updated_at: "2026-09-12T12:00:00.000Z",
  };
}

const jwtIdentity = (actor: ResolvedActor): JwtIdentity => ({
  email: actor.email,
  name: actor.displayName ?? undefined,
  subject: actor.authUserId,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CurrentUserService", () => {
  it("createCurrentUserServiceTest returns the injected profile", async () => {
    const profile = profileFor(alphaActor);
    const layer = createCurrentUserServiceTest({
      getCurrentUser: Effect.succeed(profile),
    });

    expect(
      await Effect.runPromise(
        Effect.provide(
          Effect.flatMap(CurrentUserService, (s) => s.getCurrentUser),
          Layer.provideMerge(layer, bindingsLayer),
        ),
      ),
    ).toEqual(profile);
  });

  it("createCurrentUserServiceTest defaults to ActiveOrganizationRequiredError", async () => {
    const error = await Effect.runPromise(
      Effect.provide(
        Effect.flip(Effect.flatMap(CurrentUserService, (s) => s.getCurrentUser)),
        Layer.provideMerge(createCurrentUserServiceTest(), bindingsLayer),
      ),
    );

    expect(error).toEqual(
      new ActiveOrganizationRequiredError({
        message: "The authenticated identity is not an active organization member.",
      }),
    );
  });

  it("createCurrentUserServiceLive passes env and claims to the loader and returns the profile", async () => {
    const env = fakeEnv();
    const profile = profileFor(alphaActor);
    const received: Array<{ claims: SessionClaims; env: ApiRuntimeEnv }> = [];
    const layer = createCurrentUserServiceLive(
      env,
      alphaActor.claims,
      async (passedEnv, claims) => {
        received.push({ claims, env: passedEnv });
        return profile;
      },
    );

    expect(
      await Effect.runPromise(
        Effect.provide(
          Effect.flatMap(CurrentUserService, (s) => s.getCurrentUser),
          Layer.provideMerge(layer, bindingsLayer),
        ),
      ),
    ).toEqual(profile);
    expect(received).toEqual([{ claims: alphaActor.claims, env }]);
  });

  it("createCurrentUserServiceLive fails with ActiveOrganizationRequiredError when loader returns null", async () => {
    const layer = createCurrentUserServiceLive(fakeEnv(), alphaActor.claims, async () => null);

    const error = await Effect.runPromise(
      Effect.provide(
        Effect.flip(Effect.flatMap(CurrentUserService, (s) => s.getCurrentUser)),
        Layer.provideMerge(layer, bindingsLayer),
      ),
    );

    expect(error).toBeInstanceOf(ActiveOrganizationRequiredError);
  });

  it("createCurrentUserServiceLive maps loader exceptions to DatabaseError preserving cause", async () => {
    const cause = new Error("connection terminated unexpectedly");
    const layer = createCurrentUserServiceLive(fakeEnv(), alphaActor.claims, async () => {
      throw cause;
    });

    const error = await Effect.runPromise(
      Effect.provide(
        Effect.flip(Effect.flatMap(CurrentUserService, (s) => s.getCurrentUser)),
        Layer.provideMerge(layer, bindingsLayer),
      ),
    );

    expect(error).toEqual(
      new DatabaseError({ cause, message: "connection terminated unexpectedly" }),
    );
  });

  it("createCurrentUserServiceLive records a current_user.load span with identity attributes", async () => {
    const recorder = createNativeTracingRecorder();
    const layer = createCurrentUserServiceLive(fakeEnv(), alphaActor.claims, async () =>
      profileFor(alphaActor),
    );

    await Effect.runPromise(
      Effect.flatMap(CurrentUserService, (s) => s.getCurrentUser).pipe(
        Effect.provide(
          Layer.provideMerge(layer, effectTracerLayer({ tracing: recorder.tracing })).pipe(
            Layer.provideMerge(bindingsLayer),
          ),
        ),
      ),
    );

    expect(recorder.spans).toHaveLength(1);
    expect(recorder.spans[0]).toMatchObject({
      attributes: {
        "organization.id": alphaActor.workspace.id,
        "user.id": alphaActor.authUserId,
      },
      name: "current_user.load",
      status: { code: "ok" },
    });
  });
});

describe("GET /api/v1/users/me", () => {
  it.each([
    ["Admin actor", alphaActor],
    ["Viewer actor", viewerActor],
  ])("returns the normative profile for a %s", async (_example, actor) => {
    const expected = profileFor(actor);
    const seenClaims: SessionClaims[] = [];
    const app = createApiApp({
      loadCurrentUser: async (_env, claims) => {
        seenClaims.push(claims);
        return expected;
      },
      resolveActor: async () => actor,
      verifyJwtToken: async () => jwtIdentity(actor),
    });

    const response = await app.request(
      "/api/v1/users/me",
      { headers: { Authorization: "Bearer test-only.jwt" } },
      baseEnv,
    );

    expect(response.status).toEqual(200);
    expect(await response.json()).toEqual(expected);
    expect(seenClaims).toEqual([actor.claims]);
  });

  it("emits native users.me.get and current_user.load spans", async () => {
    const recorder = createNativeTracingRecorder();
    registerNativeTracing(recorder.tracing);
    try {
      const app = createApiApp({
        loadCurrentUser: async () => profileFor(alphaActor),
        resolveActor: async () => alphaActor,
        verifyJwtToken: async () => jwtIdentity(alphaActor),
      });

      const response = await app.request(
        "/api/v1/users/me",
        {
          headers: {
            Authorization: "Bearer test-only.jwt",
            "X-Request-ID": "req-trace-users-me",
          },
        },
        baseEnv,
      );

      expect(response.status).toEqual(200);
      expect(response.headers.get("X-Trace-ID")).toMatch(/^[\da-f]{32}$/);
      expect(recorder.spans.map((span) => span.name)).toEqual(
        expect.arrayContaining(["current_user.load", "users.me.get"]),
      );
    } finally {
      resetNativeTracingForTests();
    }
  });

  it("fails closed with 403 when actor resolution rejects the workspace", async () => {
    const app = createApiApp({
      loadCurrentUser: async () => profileFor(alphaActor),
      resolveActor: async () => {
        throw new CoreApiError(
          403,
          "workspace_forbidden",
          "The selected workspace is not accessible to this account.",
        );
      },
      verifyJwtToken: async () => jwtIdentity(alphaActor),
    });

    const response = await app.request(
      "/api/v1/users/me",
      { headers: { Authorization: "Bearer test-only.jwt" } },
      baseEnv,
    );

    expect(response.status).toEqual(403);
    expect(await response.json()).toMatchObject({
      error: { code: "workspace_forbidden" },
    });
  });
});
