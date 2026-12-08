import { ProviderHttpClient, ProviderRegistry } from "@meltiply/providers";
import { z } from "zod";
import type { Hono } from "hono";
import { createApiApp } from "../src/app";
import { CoreApiError } from "../src/api-errors";
import type { ApiRuntimeEnv, ApiWorkerEnvironment } from "../src/bindings";

interface RequirementsSmokeEnv extends ApiRuntimeEnv {
  REQUIREMENTS_UPSTREAM: Fetcher;
  SMOKE_SUBJECT: string;
  SMOKE_EMAIL: string;
}

const requirementsSchema = z.object({
  commentAllowed: z.boolean(),
  creatorAvatarUrl: z.string(),
  creatorDisplayName: z.string(),
  creatorUsername: z.string(),
  duetAllowed: z.boolean(),
  maxVideoDurationSeconds: z.number(),
  platform: z.literal("tiktok"),
  privacyLevels: z.array(z.literal("PUBLIC_TO_EVERYONE")),
  stitchAllowed: z.boolean(),
});
let app: Hono<ApiWorkerEnvironment> | undefined;

export default {
  fetch(
    request: Request,
    env: RequirementsSmokeEnv,
    ctx: ExecutionContext,
  ): Promise<Response> | Response {
    if (!app) {
      const registry = new ProviderRegistry();
      const capability = registry
        .capabilities()
        .find((candidate) => candidate.platform === "tiktok");
      if (!capability) throw new Error("TikTok capability fixture is missing");
      const http = new ProviderHttpClient({
        allowedOrigins: ["https://controlled-requirements.test"],
        fetch: (input, init) => env.REQUIREMENTS_UPSTREAM.fetch(input, init),
      });
      registry.register("tiktok", {
        capability: {
          ...capability,
          analytics: false,
          comments: false,
          reply: false,
          publish: false,
          connect_available: false,
        },
        transferModes: [],
        getPublicationRequirements: async (context) => {
          const response = await http.request(context, {
            url: "https://controlled-requirements.test/requirements",
            method: "GET",
            headers: { "X-Request-ID": context.requestId },
          });
          return requirementsSchema.parse(response.body);
        },
      });
      app = createApiApp({
        providerRegistry: registry,
        verifyJwtToken: async (_bindings, token) => {
          if (token !== "controlled-requirements-smoke") {
            throw new CoreApiError(401, "unauthorized", "Invalid smoke identity");
          }
          return { subject: env.SMOKE_SUBJECT, email: env.SMOKE_EMAIL, emailVerified: true };
        },
      });
    }
    return app.fetch(request, { ...env }, ctx);
  },
};
