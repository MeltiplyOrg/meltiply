import { databaseOf } from "../test-support/bindings";
import type { BetterAuthInstance, JwtIdentity } from "@meltiply/auth";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ResolvedActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import { authPolicyHandler } from "../src/auth-policy";
import { CoreApiError } from "../src/api-errors";
import type { ApiRuntimeEnv } from "../src/bindings";

const database = vi.hoisted(() => ({
  pool: { connect: vi.fn(), query: vi.fn() },
  withSystemTransactionEffect: vi.fn(),
}));

vi.mock("../src/database", () => ({
  authenticatedPoolFor: () => database.pool,
  systemPoolFor: () => database.pool,
  withSystemTransactionEffect: database.withSystemTransactionEffect,
}));

const setupSecret = "setup-secret-with-at-least-32-characters";
const env = {
  APP_URL: "https://app.example.test",
  AUTH_SETUP_SECRET: setupSecret,
  ENVIRONMENT: "test",
  VERSION: "test",
} satisfies ApiRuntimeEnv;
const databaseEnv = {
  ...env,
  DB_SYSTEM: { connectionString: "postgres://system.example.test/meltiply" } as Hyperdrive,
} satisfies ApiRuntimeEnv;
const identity: JwtIdentity = { email: "owner@example.test", subject: "auth-owner" };
const actor: ResolvedActor = {
  authUserId: "auth-owner",
  claims: {
    organizationId: "00000000-0000-4000-8000-000000000001",
    organizationRole: "admin",
    subject: "auth-owner",
    userId: "00000000-0000-4000-8000-000000000011",
  },
  displayName: "Owner",
  email: "owner@example.test",
  isInstallationOwner: true,
  role: "admin",
  userId: "00000000-0000-4000-8000-000000000011",
  workspace: { id: "00000000-0000-4000-8000-000000000001", name: "Workspace", slug: "workspace" },
};
const authorized = { headers: { Authorization: "Bearer session-token" } };

function postgresTypeError(message: string) {
  return Object.assign(new Error(message), { code: "22P02" });
}

function flowTransaction(values: readonly unknown[]) {
  const rejected = values.find((value) => typeof value === "number" && !Number.isInteger(value));
  if (rejected !== undefined) {
    return Effect.die(postgresTypeError("invalid input syntax for type bigint"));
  }
  if (typeof values[0] === "string" && values[0].startsWith("not-")) {
    return Effect.die(postgresTypeError("invalid input syntax for type uuid"));
  }
  return Effect.succeed({ rowCount: 0, rows: [] });
}

beforeEach(() => {
  database.pool.connect.mockReset();
  database.pool.query.mockReset();
  database.withSystemTransactionEffect.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tenant authentication boundary", () => {
  it("returns a typed identity rejection instead of an internal error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = createApiApp({
      verifyJwtToken: async () => {
        throw new CoreApiError(
          403,
          "email_verification_required",
          "Verify your email to continue.",
        );
      },
    });

    const response = await app.request("/api/v1/users/me", authorized, env);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "email_verification_required" },
    });
  });
});

describe("first-account bootstrap", () => {
  it("serializes setup with a transaction-scoped advisory lock", async () => {
    const statements: string[] = [];
    database.pool.connect.mockResolvedValue({
      query: async (text: string) => {
        statements.push(text);
        return { rowCount: 0, rows: [] };
      },
      release: () => undefined,
    });
    database.pool.query.mockImplementation(async (text: string) => ({
      rows: text.includes('FROM "user"') ? [{ initialized: false }] : [],
    }));
    database.withSystemTransactionEffect.mockImplementation(
      (operation: (client: unknown) => Effect.Effect<unknown>) =>
        operation({
          query: (text: string) =>
            Effect.sync(() => {
              statements.push(text);
              return { rowCount: 0, rows: [] };
            }),
        }),
    );
    const handler = vi.fn(async () => Response.json({ user: { id: "auth-owner" } }));
    const auth: BetterAuthInstance = { handler, getSession: async () => null };

    const response = await authPolicyHandler(env, databaseOf(env), auth).handler(
      new Request("https://app.example.test/api/auth/sign-up/email", {
        body: JSON.stringify({
          email: "owner@example.test",
          name: "Owner",
          password: "correct horse battery",
        }),
        headers: { "Content-Type": "application/json", "X-Setup-Secret": setupSecret },
        method: "POST",
      }),
    );

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
    expect(statements.some((text) => text.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(statements.some((text) => text.includes("pg_advisory_lock("))).toBe(false);
  });
});

describe("flow explorer input", () => {
  beforeEach(() => {
    database.withSystemTransactionEffect.mockImplementation(
      (operation: (client: unknown) => Effect.Effect<unknown>) =>
        operation({
          query: (_text: string, values: readonly unknown[] = []) => flowTransaction(values),
        }),
    );
  });

  const app = () =>
    createApiApp({
      resolveActor: async () => actor,
      verifyJwtToken: async () => identity,
    });

  it("treats a malformed run id as an unknown run", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const run = await app().request("/api/v1/flows/runs/not-a-uuid", authorized, databaseEnv);
    const steps = await app().request(
      "/api/v1/flows/runs/not-a-uuid/steps",
      authorized,
      databaseEnv,
    );

    expect(run.status).toBe(404);
    expect(steps.status).toBe(200);
    await expect(steps.json()).resolves.toEqual({ steps: [] });
  });

  it("truncates a fractional run limit before querying", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await app().request("/api/v1/flows/runs?limit=1.5", authorized, databaseEnv);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ runs: [] });
  });
});
