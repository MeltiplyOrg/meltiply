import { expect, test } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import {
  apiRolloutVersion,
  apiWorkerName,
  apiWorkerResource,
  defaultApiWorkerConfig,
} from "./api-worker";
import type { ApiWorkerConfig } from "./api-worker";
import { automationWorkerResource, defaultAutomationWorkerConfig } from "./automation-worker";
import { cloudflareDnsNamePattern } from "./dns-stage";
import { hyperdriveConnectionResources, type HyperdriveUrls } from "./hyperdrive";
import { planForTest, propsOf, resourceFqn, wireBindingType } from "./test-support/plan-test";
import { queueResources } from "./queues";
import { defaultMeltiplyStackConfig, makeMeltiplyStack, meltiplyProviders } from "./stack";
import { parseStageName } from "./stages";
import { assetsBucketResource, defaultStorageConfig } from "./storage";
import { apiWorkersDev } from "./worker-defaults";
import { stateWorkerResource } from "./state-worker";

process.env.MELTIPLY_AUTHENTICATED_DATABASE_URL =
  "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply";
process.env.MELTIPLY_SYSTEM_DATABASE_URL =
  "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply";

const stageName = "dev_openbot";
const harness = Test.make({
  providers: meltiplyProviders,
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: stageName,
});

const hyperdriveUrls = {
  authenticatedUrl: Redacted.make(
    "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply",
  ),
  systemUrl: Redacted.make(
    "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply",
  ),
  devAuthenticatedUrl: Redacted.make("postgres://meltiply_rls:local@127.0.0.1:5432/meltiply"),
  devSystemUrl: Redacted.make("postgres://meltiply_system:local@127.0.0.1:5432/meltiply"),
} satisfies HyperdriveUrls;

const automationTestConfig = {
  ...defaultAutomationWorkerConfig,
  localDevMode: "external" as const,
};

const apiProgram = (config: ApiWorkerConfig) =>
  Effect.orDie(
    Effect.gen(function* () {
      const stage = parseStageName(stageName);
      const assets = yield* assetsBucketResource(stage, defaultStorageConfig);
      const hyperdrive = yield* hyperdriveConnectionResources(stage, hyperdriveUrls);
      const queueTopology = yield* queueResources(stage);
      const automationWorker = yield* automationWorkerResource(stage, {
        assets,
        hyperdrive,
        queues: queueTopology,
        config: automationTestConfig,
        dev: true,
      });
      const stateWorker = yield* stateWorkerResource(stage);
      const worker = yield* apiWorkerResource(stage, {
        assets,
        automationWorker,
        hyperdrive,
        stateWorker,
        config,
        dev: true,
      });
      return { assets, automationWorker, hyperdrive, queueTopology, stateWorker, worker };
    }),
  );

test("api worker names and workers.dev settings match managed environment conventions", () => {
  expect(apiWorkerName(parseStageName("staging"))).toBe("meltiply-api");
  expect(apiWorkerName(parseStageName("production"))).toBe("meltiply-api-production");
  expect(apiWorkerName(parseStageName("pr-123"))).toBe("meltiply-api-pr-123");
  expect(apiWorkerName(parseStageName("dev_openbot"))).toMatch(
    /^meltiply-api-dev-openbot-[0-9a-f]{8}$/,
  );
  expect(apiWorkerName(parseStageName("dev_a_b"))).not.toBe(
    apiWorkerName(parseStageName("dev_a-b")),
  );
  for (const stageName of ["dev_openbot", "dev_a_b", "dev_a-b"]) {
    const name = apiWorkerName(parseStageName(stageName));
    expect(name).toMatch(cloudflareDnsNamePattern);
    expect(name).not.toContain("_");
    expect(name.length).toBeLessThanOrEqual(63);
  }
  expect(apiWorkersDev(parseStageName("dev_openbot"))).toEqual({
    enabled: true,
    previewsEnabled: false,
  });
  expect(apiWorkersDev(parseStageName("staging"))).toEqual({
    enabled: false,
    previewsEnabled: true,
  });
});

test("api worker validates and declares gradual rollout traffic", () => {
  expect(apiRolloutVersion({ ...defaultApiWorkerConfig, rolloutTraffic: 25 })).toEqual({
    version: { traffic: 25 },
  });
  expect(apiRolloutVersion(defaultApiWorkerConfig)).toEqual({});
  for (const rolloutTraffic of [-1, 101, 12.5]) {
    expect(() => apiRolloutVersion({ ...defaultApiWorkerConfig, rolloutTraffic })).toThrow(
      "rolloutTraffic",
    );
  }
});

harness.test.provider(
  "api worker plan carries exact bindings, CPU limit, vars, and redacted secrets",
  (stack) =>
    Effect.gen(function* () {
      const config = {
        ...defaultApiWorkerConfig,
        accessPolicyAud: "access-audience",
        accessTeamDomain: "https://meltiply.cloudflareaccess.com",
        allowedOrigins: ["https://staging.meltiply.com", "https://app.example.com"],
        operatorHostname: "ops.staging.meltiply.com",
      } satisfies ApiWorkerConfig;
      const plan = yield* planForTest(stack, apiProgram(config));
      const apiNode = plan.resources["ApiWorker"];
      expect(apiNode?.action).toBe("create");
      const props = propsOf(apiNode);
      expect(props.name).toBe(apiWorkerName(parseStageName(stageName)));
      expect(props.limits).toEqual({ cpuMs: 30000 });
      const env = props.env;
      if (env === undefined) throw new TypeError("api worker env is missing");

      expect(resourceFqn(env.ASSETS)).toBe("Assets");
      expect(resourceFqn(env.DB_AUTHENTICATED)).toBe("DB_AUTHENTICATED");
      expect(resourceFqn(env.DB_SYSTEM)).toBe("DB_SYSTEM");
      expect(env.MAIL).toMatchObject({
        kind: "Cloudflare.Email.SendEmail",
        name: "MAIL",
        allowedSenderAddresses: ["noreply@staging.meltiply.com"],
      });
      expect(env.OAUTH_STATE).toMatchObject({
        className: "OAuthStateCoordinator",
      });
      expect(env.AUTOMATION).toBeDefined();
      expect(env.ALLOWED_ORIGINS).toBe("https://app.example.com,https://staging.meltiply.com");
      expect(env.ACCESS_POLICY_AUD).toBe("access-audience");
      expect(env.ACCESS_TEAM_DOMAIN).toBe("https://meltiply.cloudflareaccess.com");
      expect(env.OPERATOR_HOSTNAME).toBe("ops.staging.meltiply.com");
      expect(env.ENVIRONMENT).toBe("dev_openbot");
      expect(env.DEPLOYMENT_CATEGORY).toBe("managed");
      expect(env.DEPLOYMENT_MODE).toBe("selfhost");
      expect(env.LOG_SAMPLE_RATE).toBe("0.1");
      for (const key of [
        "AUTH_SETUP_SECRET",
        "BETTER_AUTH_SECRET",
        "TOKEN_ENCRYPTION_KEY",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
      ]) {
        expect(Redacted.isRedacted(env[key])).toBe(true);
        expect(wireBindingType(apiNode, key)).toBe("secret_text");
      }
      expect(wireBindingType(apiNode, "ASSETS")).toBe("r2_bucket");
      expect(wireBindingType(apiNode, "DB_AUTHENTICATED")).toBe("hyperdrive");
      expect(wireBindingType(apiNode, "DB_SYSTEM")).toBe("hyperdrive");
      expect(wireBindingType(apiNode, "MAIL")).toBe("send_email");
      expect(wireBindingType(apiNode, "OAUTH_STATE")).toBe("durable_object_namespace");
      expect(wireBindingType(apiNode, "AUTOMATION")).toBe("service");
    }),
  { timeout: 30_000 },
);

harness.test.provider(
  "s3 mode omits ASSETS and invalid api config is rejected before deployment",
  (stack) =>
    Effect.gen(function* () {
      const s3Config = {
        ...defaultApiWorkerConfig,
        objectStorageProvider: "s3" as const,
        s3: {
          bucket: "meltiply-assets-s3",
          endpoint: "https://s3.example.com",
          forcePathStyle: true,
          region: "auto",
        },
      };
      const plan = yield* planForTest(stack, apiProgram(s3Config));
      const env = propsOf(plan.resources["ApiWorker"]).env;
      if (env === undefined) throw new TypeError("api worker env is missing");
      expect(env.ASSETS).toBeUndefined();
      expect(env.OBJECT_STORAGE_PROVIDER).toBe("s3");
      expect(Redacted.isRedacted(env.S3_ACCESS_KEY_ID)).toBe(true);
      expect(Redacted.isRedacted(env.S3_SECRET_ACCESS_KEY)).toBe(true);

      const invalidConfigs = [
        {
          ...defaultApiWorkerConfig,
          accessPolicyAud: "aud-only",
        },
        {
          ...defaultApiWorkerConfig,
          appUrl: "https://staging.meltiply.com/path",
        },
        {
          ...defaultApiWorkerConfig,
          providerAcceptance: {
            ...defaultApiWorkerConfig.providerAcceptance,
            facebook: true,
          },
        },
      ] satisfies ApiWorkerConfig[];
      for (const config of invalidConfigs) {
        const exit = yield* Effect.exit(planForTest(stack, apiProgram(config)));
        expect(exit._tag).toBe("Failure");
      }
    }),
  { timeout: 30_000 },
);

harness.test(
  "deploys api worker in memory and serves health without live credentials",
  Effect.gen(function* () {
    const stack = makeMeltiplyStack(
      inMemoryState(),
      {
        ...defaultMeltiplyStackConfig,
        automation: automationTestConfig,
      },
      () => Effect.void,
    );
    const output = yield* harness.deploy(stack, { stage: stageName });
    try {
      expect(output.apiWorker.workerName).toBe(apiWorkerName(parseStageName(stageName)));
      expect(output.apiWorker.url).toBeDefined();
      if (!output.apiWorker.url) throw new TypeError("api worker local URL is missing");
      const response = yield* Effect.promise(() =>
        fetch(new URL("/api/v1/health", output.apiWorker.url)),
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.json());
      expect(body).toMatchObject({
        environment: "dev_openbot",
        status: "ok",
        version: defaultApiWorkerConfig.version,
      });
      expect(response.headers.get("x-request-id")).toBeTruthy();

      const readiness = yield* Effect.promise(async () => {
        const ready = await fetch(new URL("/api/v1/ready", output.apiWorker.url));
        return ready.json<{
          components: { name: string; status: string }[];
        }>();
      });
      expect(
        readiness.components
          .filter((component) => !component.name.startsWith("DB_"))
          .filter((component) => component.status !== "ready"),
      ).toEqual([]);
      expect(readiness.components.map((component) => component.name)).toEqual(
        expect.arrayContaining(["ASSETS", "AUTOMATION", "MAIL", "OAUTH_STATE"]),
      );

      const protectedResponse = yield* Effect.promise(() =>
        fetch(new URL("/api/v1/me", output.apiWorker.url)),
      );
      expect(protectedResponse.status).toBe(401);
      expect(yield* Effect.promise(() => protectedResponse.json())).toMatchObject({
        error: { code: "authentication_required" },
      });
    } finally {
      yield* harness.destroy(stack, { stage: stageName });
    }
  }),
  { timeout: 30_000 },
);
