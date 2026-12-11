import { createBetterAuth } from "@meltiply/auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { Hono } from "hono";
import { describe, expect, it } from "vite-plus/test";

import type { ResolvedActor } from "../src/actor-types";
import { authPolicyHandler } from "../src/auth-policy";
import { enforceWorkspaceCapabilities } from "../src/authorization";
import type { ApiWorkerEnvironment, DatabaseBinding } from "../src/bindings";

const origin = "https://app.meltiply.test";
const thirtyMinutes = 30 * 60 * 1000;

async function setup(impersonatedBy: string | null = "operator-subject-1") {
  const now = new Date();
  const session = {
    id: "session-1",
    token: "handoff-token",
    userId: "user-1",
    expiresAt: new Date(now.getTime() + thirtyMinutes),
    createdAt: now,
    updatedAt: now,
    clientChannel: "web",
    impersonatedBy,
  };
  const store = {
    account: [],
    deviceCode: [],
    jwks: [],
    session: [{ ...session }],
    twoFactor: [],
    user: [
      {
        id: "user-1",
        email: "viewed@meltiply.test",
        emailVerified: true,
        name: "Viewed User",
        createdAt: now,
        updatedAt: now,
        role: "user",
        banned: false,
        twoFactorEnabled: false,
      },
    ],
    verification: [],
  };
  const auth = authPolicyHandler(
    { DEPLOYMENT_MODE: "cloud", ENVIRONMENT: "test" } as never,
    {} as DatabaseBinding,
    await createBetterAuth({
      baseURL: origin,
      database: memoryAdapter(store),
      requireEmailVerification: false,
      secret: "meltiply-local-auth-secret-32-chars-long",
    }),
  );
  const call = (path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) =>
    auth.handler(
      new Request(`${origin}/api/auth/${path}`, {
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        headers: {
          Origin: origin,
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          ...init.headers,
        },
        method: init.body === undefined ? "GET" : "POST",
      }),
    );
  return { call, expiresAt: session.expiresAt.getTime(), store };
}

function cookieFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describe("impersonation on the application host", () => {
  it("turns the link token into a secure session cookie exactly once", async () => {
    const { call, store } = await setup();
    const accepted = await call("impersonation/accept", { body: { token: "handoff-token" } });
    expect(accepted.status).toBe(200);
    expect(cookieFrom(accepted)).toContain("__Secure-better-auth.session_token=");
    expect(store.session[0]?.token).not.toBe("handoff-token");

    const replay = await call("impersonation/accept", { body: { token: "handoff-token" } });
    expect(replay.status).toBe(401);
  });

  it("refuses to hand over an ordinary session", async () => {
    const { call } = await setup(null);
    const response = await call("impersonation/accept", { body: { token: "handoff-token" } });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: "impersonation_link_invalid" });
  });

  it("allows reading the session without extending it, and blocks everything else", async () => {
    const { call, expiresAt, store } = await setup();
    const cookie = cookieFrom(
      await call("impersonation/accept", { body: { token: "handoff-token" } }),
    );
    const viewing: Record<string, string>[] = [
      { Cookie: cookie },
      { Authorization: `Bearer ${store.session[0]?.token}` },
    ];
    for (const headers of viewing) {
      const current = await call("get-session", { headers });
      expect(current.status).toBe(200);
      await expect(current.json()).resolves.toMatchObject({ user: { id: "user-1" } });
      expect(current.headers.get("set-auth-jwt")).toBeTruthy();
      expect(store.session[0]?.expiresAt.getTime()).toBe(expiresAt);

      for (const path of ["list-sessions", "token", "device?user_code=ABCDEF"]) {
        expect((await call(path, { headers })).status, path).toBe(403);
      }
      for (const path of ["sign-out", "change-password", "device/approve", "update-user"]) {
        const blocked = await call(path, { body: {}, headers });
        expect(blocked.status, path).toBe(403);
        await expect(blocked.json()).resolves.toMatchObject({ code: "impersonation_restricted" });
      }
    }
    expect(store.session).toHaveLength(1);
  });

  it("leaves ordinary sessions alone", async () => {
    const { call } = await setup(null);
    const response = await call("list-sessions", {
      headers: { Authorization: "Bearer handoff-token" },
    });
    expect(response.status).toBe(200);
  });
});

function workspaceApi(impersonatedBy: string | null) {
  const actor: ResolvedActor = {
    authUserId: "user-1",
    claims: { organizationId: "ws-1", organizationRole: "admin", subject: "user-1", userId: "u-1" },
    displayName: "Viewed User",
    email: "viewed@meltiply.test",
    ...(impersonatedBy ? { impersonatedBy } : {}),
    isInstallationOwner: false,
    role: "admin",
    userId: "u-1",
    workspace: { id: "ws-1", name: "Workspace", slug: "workspace" },
  };
  const app = new Hono<ApiWorkerEnvironment>();
  app.use("*", async (c, next) => {
    c.set("actor", actor);
    c.set("requestId", "request-1");
    await next();
  });
  app.use("*", enforceWorkspaceCapabilities);
  app.all("*", (c) => c.text("reached"));
  return async (method: string, path: string) =>
    (await app.request(`/api/v1/${path}`, { method })).status;
}

const sensitive = [
  ["POST", "users/me/deletion"],
  ["POST", "workspaces/ws-1/deletion"],
  ["POST", "workspaces/ws-1/billing/checkout"],
  ["POST", "workspaces/ws-1/billing/portal"],
  ["POST", "workspaces/ws-1/invitations"],
  ["PATCH", "workspaces/ws-1/members/u-2"],
  ["DELETE", "workspaces/ws-1/members/u-2"],
  ["POST", "workspace-invitations/token/accept"],
  ["POST", "installation/ownership-transfer"],
  ["GET", "workspaces/ws-1/export"],
] as const;

describe("workspace API while impersonating", () => {
  it("rejects account, access, billing and export requests but keeps reads and content work", async () => {
    const viewing = workspaceApi("operator-subject-1");
    for (const [method, path] of sensitive) {
      expect(await viewing(method, path), `${method} ${path}`).toBe(403);
    }
    expect(await viewing("GET", "workspaces/ws-1/members")).toBe(200);
    expect(await viewing("POST", "posts")).toBe(200);
    expect(await viewing("POST", "impersonation/end")).toBe(200);
  });

  it("lets the real user make the same requests", async () => {
    const direct = workspaceApi(null);
    for (const [method, path] of sensitive) {
      expect(await direct(method, path), `${method} ${path}`).toBe(200);
    }
  });
});
