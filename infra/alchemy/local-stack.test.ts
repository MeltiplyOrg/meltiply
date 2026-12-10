import { expect, test as unitTest } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { inMemoryState } from "alchemy";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";

import { localStackConfig } from "./local-stack";
import { makeMeltiplyStack, meltiplyProviders } from "./stack";

process.env.MELTIPLY_AUTHENTICATED_DATABASE_URL =
  "postgres://meltiply_rls:test-secret-password@db.example.com:5432/meltiply";
process.env.MELTIPLY_SYSTEM_DATABASE_URL =
  "postgres://meltiply_system:test-secret-password@db.example.com:5432/meltiply";
process.env.CLOUDFLARE_API_TOKEN ??= "local-stack-test-token";
process.env.CLOUDFLARE_ACCOUNT_ID ??= "00000000000000000000000000000000";

unitTest("runs every queue consumer against the local Workers on the default ports", () => {
  const config = localStackConfig({}, "x64");

  expect(config.queues).toMatchObject({ attachConsumers: true, deliveryPaused: false });
  expect(config.api.local).toMatchObject({ host: "127.0.0.1", port: 8787, mail: true });
  expect(config.api.local?.vars).toMatchObject({
    ENVIRONMENT: "local",
    BETTER_AUTH_JWKS_URL: "http://127.0.0.1:8787/api/auth/jwks",
    R2_ENDPOINT: "http://127.0.0.1:8787",
  });
  expect(config.api.local?.main).toBeUndefined();
  expect(config.automation.local?.main).toBeUndefined();
  expect(config.frontends.localApp).toEqual({ host: "127.0.0.1", port: 3000 });
  expect(config.frontends.localPublicSite).toEqual({ host: "127.0.0.1", port: 4321 });
});

unitTest("keeps the automation Worker on loopback when the API host is network-wide", () => {
  // A non-loopback MELTIPLY_DEV_HOST makes local-env.sh set MELTIPLY_API_HOST
  // to 0.0.0.0 so the browser-facing API is reachable; the queue-only
  // automation Worker must not follow it onto the network.
  const config = localStackConfig({ MELTIPLY_API_HOST: "0.0.0.0" }, "x64");

  expect(config.api.local?.host).toBe("0.0.0.0");
  expect(config.automation.local?.host).toBe("127.0.0.1");
});

unitTest("takes ports, origins, and Provider settings from the environment", () => {
  const config = localStackConfig(
    {
      MELTIPLY_API_PORT: "9911",
      APP_URL: "https://app.example.test",
      ALLOWED_ORIGINS: "http://127.0.0.1:3000, https://app.example.test,",
      TIKTOK_CLIENT_SECRET: "tiktok-test-secret",
      PROVIDER_ORIGIN_TIKTOK_API: "http://127.0.0.1:9000",
      UNRELATED_SECRET: "never-forwarded",
    },
    "x64",
  );

  expect(config.api.allowedOrigins).toEqual(["http://127.0.0.1:3000", "https://app.example.test"]);
  expect(config.api.appUrl).toBe("https://app.example.test");
  const vars = config.automation.local?.vars ?? {};
  expect(vars.R2_ENDPOINT).toBe("http://127.0.0.1:9911");
  expect(vars).toHaveProperty("PROVIDER_ORIGIN_TIKTOK_API");
  expect(vars).not.toHaveProperty("UNRELATED_SECRET");
  const secret = vars.TIKTOK_CLIENT_SECRET;
  expect(Redacted.isRedacted(secret)).toBe(true);
  expect(JSON.stringify(config)).not.toContain("tiktok-test-secret");
});

unitTest("builds the processor natively only when the host platform is requested", () => {
  const emulated = localStackConfig({}, "arm64").automation.localMediaProcessor;
  const native = localStackConfig({ ALCHEMY_LOCAL_CONTAINER_PLATFORM: "host" }, "arm64").automation
    .localMediaProcessor;
  const disabled = localStackConfig({ MELTIPLY_DEV_CONTAINERS: "false" }, "arm64").automation
    .localMediaProcessor;

  expect(emulated).toMatchObject({ enabled: true, buildArgs: {} });
  expect(native).toMatchObject({
    enabled: true,
    buildArgs: { PROCESSOR_PLATFORM: "linux/arm64" },
  });
  expect(disabled).toEqual({ enabled: false });
});

unitTest("uses the controlled Provider entrypoints only for acceptance runs", () => {
  const config = localStackConfig({ MELTIPLY_DEV_ACCEPTANCE: "true" }, "x64");

  expect(config.api.local?.main).toEndWith("workers/api/test-support/alchemy.ts");
  expect(config.automation.local?.main).toEndWith("workers/automation/test-support/alchemy.ts");
  expect(config.api.local?.mail).toBe(false);
});

unitTest("rejects settings that would start a half-configured stack", () => {
  expect(() => localStackConfig({ MELTIPLY_API_PORT: "http" })).toThrow("MELTIPLY_API_PORT");
  expect(() => localStackConfig({ MELTIPLY_DEV_CONTAINERS: "yes" })).toThrow(
    "MELTIPLY_DEV_CONTAINERS",
  );
  expect(() => localStackConfig({ OBJECT_STORAGE_PROVIDER: "s3" })).toThrow("S3_BUCKET");
  expect(() =>
    localStackConfig({ MELTIPLY_DEV_ACCEPTANCE: "true", MELTIPLY_DEV_CONTAINERS: "false" }),
  ).toThrow("MELTIPLY_DEV_CONTAINERS=true");
});

const deployHarness = Test.make({
  providers: meltiplyProviders,
  state: inMemoryState(),
  dev: false,
  sidecar: false,
  stage: "dev_openbot",
});

deployHarness.test(
  "refuses to deploy the local development overrides",
  Effect.gen(function* () {
    const stack = makeMeltiplyStack(inMemoryState(), localStackConfig({}), () => Effect.void);
    const exit = yield* Effect.exit(deployHarness.deploy(stack, { stage: "dev_openbot" }));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.pretty(exit.cause)).toContain("local development overrides require alchemy dev");
    }
  }),
);
