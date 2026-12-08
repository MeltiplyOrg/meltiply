import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import type { ResolvedActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import type { ApiRuntimeEnv } from "../src/bindings";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const runId = "00000000-0000-4000-8000-000000000777";
const actor: ResolvedActor = {
  authUserId: "auth-owner",
  claims: {
    organizationId: workspaceId,
    organizationRole: "admin",
    subject: "auth-owner",
    userId: "00000000-0000-4000-8000-000000000011",
  },
  displayName: "Owner",
  email: "owner@example.test",
  isInstallationOwner: true,
  role: "admin",
  userId: "00000000-0000-4000-8000-000000000011",
  workspace: { id: workspaceId, name: "Workspace", slug: "workspace" },
};
const environment = (name: ApiRuntimeEnv["ENVIRONMENT"]) =>
  ({
    ALLOWED_ORIGINS: "http://localhost:3000",
    APP_URL: "http://localhost:3000",
    ENVIRONMENT: name,
    VERSION: "test",
  }) satisfies ApiRuntimeEnv;

const get = (path: string, env: ApiRuntimeEnv) =>
  createApiApp({
    resolveActor: async () => actor,
    verifyJwtToken: async () => ({ email: "owner@example.test", subject: "auth-owner" }),
  }).request(`/api/v1${path}`, { headers: { Authorization: "Bearer session-token" } }, env);

const paths = ["/flows/graph", "/flows/runs", `/flows/runs/${runId}`, `/flows/runs/${runId}/steps`];

describe("flow explorer feature gate", () => {
  it.each(["selfhost", "staging", "preview", "production"] as const)(
    "answers every route with 404 in %s, even without a run",
    async (name) => {
      for (const path of paths) {
        const response = await get(path, environment(name));

        expect(response.status).toEqual(404);
        expect(await response.json()).toMatchObject({
          error: { code: "not_found", message: "The route was not found." },
        });
      }
    },
  );

  it("answers without a database in a local build", async () => {
    const env = environment("local");
    const graph = z.object({ nodes: z.array(z.unknown()).min(1) });

    expect(await (await get("/flows/runs", env)).json()).toEqual({ runs: [] });
    expect(await (await get(`/flows/runs/${runId}/steps`, env)).json()).toEqual({ steps: [] });
    expect((await get(`/flows/runs/${runId}`, env)).status).toEqual(404);
    expect(graph.safeParse(await (await get("/flows/graph", env)).json()).success).toEqual(true);
  });
});
