import { afterAll, beforeAll, expect, mock, spyOn, test as unitTest } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";
import { readdirSync, readFileSync, rmSync } from "node:fs";

import { cloudflareStandIn } from "./cloudflare-stand-in";
import {
  frontendAppProps,
  frontendAppResource,
  publicSiteProps,
  publicSiteResource,
} from "./frontends";
import { parseStageName } from "./stages";

const stages = {
  production: parseStageName("production"),
  staging: parseStageName("staging"),
  development: parseStageName("dev_open_bot"),
  pullRequest: parseStageName("pr-222"),
};

const appProps = (stage: keyof typeof stages) =>
  frontendAppProps(stages[stage], "api-worker", { version: "1.2.3" });

unitTest("names both Workers per stage using only characters Cloudflare accepts", () => {
  const names = Object.values(stages).map((stage) => [
    frontendAppProps(stage, "api-worker", { version: "1.2.3" }).name,
    publicSiteProps(stage, {}).name,
  ]);
  expect(names).toEqual([
    ["meltiply-frontend-production", "meltiply-public"],
    ["meltiply-frontend-staging", "meltiply-public-staging"],
    ["meltiply-frontend-dev-open-bot", "meltiply-public-dev-open-bot"],
    ["meltiply-frontend-pr-222", "meltiply-public-pr-222"],
  ]);
});

unitTest("exposes workers.dev per stage and never enables preview URLs", () => {
  const exposure = Object.values(stages).map((stage) => [
    stage.kind,
    frontendAppProps(stage, "api-worker", { version: "1.2.3" }).workersDev,
    publicSiteProps(stage, {}).workersDev,
  ]);
  const on = { enabled: true, previewsEnabled: false };
  const off = { enabled: false, previewsEnabled: false };
  expect(exposure).toEqual([
    ["production", off, off],
    ["staging", on, off],
    ["development", on, on],
    ["pull-request", on, on],
  ]);
});

unitTest("builds the app in the matching Vite mode with only the deployed variables", () => {
  expect(appProps("production").mode).toBe("production");
  expect(appProps("staging").mode).toBe("staging");
  expect(appProps("development").mode).toBeUndefined();
  expect(appProps("pullRequest").mode).toBeUndefined();
  expect(appProps("production").env).toEqual({
    API: "api-worker",
    ENVIRONMENT: "production",
    VERSION: "1.2.3",
  });
});

unitTest("keeps the public site static, sessionless and prerendered with host variables", () => {
  const props = publicSiteProps(stages.production, {});
  expect(props.sessionKVBindingName).toBe(false);
  expect(props.prerenderEnvironment).toBe("node");
  expect(props.assets).toEqual({ notFoundHandling: "404-page" });
  expect(props.astro).toEqual({ output: "static" });
  expect(
    publicSiteProps(stages.production, { publicSiteUrl: "https://example.test" }).astro,
  ).toEqual({ output: "static", site: "https://example.test" });
});

const appUrl = "https://app.stand-in.example.test";
const publicSiteUrl = "https://public.stand-in.example.test";
const buildOutputs = ["frontend/app/dist", "frontend/public/dist"];
const testEnvironment = {
  APP_URL: appUrl,
  CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
  CLOUDFLARE_API_TOKEN: "stand-in-token",
  DO_NOT_TRACK: "1",
};
const previousEnvironment = Object.keys(testEnvironment).map(
  (name) => [name, process.env[name]] as const,
);

const standIn = cloudflareStandIn();

beforeAll(() => {
  Object.assign(process.env, testEnvironment);
  spyOn(globalThis, "fetch").mockImplementation(standIn.fetch);
});

afterAll(() => {
  mock.restore();
  for (const [name, value] of previousEnvironment) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const output of buildOutputs) rmSync(output, { recursive: true, force: true });
});

const { test, deploy } = Test.make({
  providers: Cloudflare.providers(),
  state: inMemoryState(),
  dev: false,
  stage: "dev_openbot",
});

const frontendsStack = Alchemy.Stack(
  "meltiply-frontends-test",
  { providers: Cloudflare.providers(), state: inMemoryState() },
  Effect.gen(function* () {
    const stage = parseStageName(yield* Alchemy.Stage);
    const api = yield* Cloudflare.Worker("ApiWorker", {
      name: "meltiply-api-stand-in",
      script: "export default { fetch: () => new Response() };",
    });
    const app = yield* frontendAppResource(stage, api, { version: "1.2.3" });
    const site = yield* publicSiteResource(stage, { publicSiteUrl });
    return { app: app.workerName, site: site.workerName };
  }),
);

test(
  "builds and uploads both frontends through Alchemy",
  Effect.gen(function* () {
    const output = yield* deploy(frontendsStack, { stage: "dev_openbot" });
    expect(standIn.unhandled).toEqual([]);
    expect(output).toEqual({
      app: "meltiply-frontend-dev-openbot",
      site: "meltiply-public-dev-openbot",
    });

    const app = standIn.uploads.get(output.app);
    expect(app?.bindings.filter(({ name }) => !name?.startsWith("ALCHEMY_"))).toEqual([
      { type: "service", name: "API", service: "meltiply-api-stand-in" },
      { type: "plain_text", name: "ENVIRONMENT", text: "dev_openbot" },
      { type: "plain_text", name: "VERSION", text: "1.2.3" },
      { type: "assets", name: "ASSETS" },
    ]);
    expect(app).toMatchObject({
      compatibility_date: "2026-11-29",
      main_module: expect.any(String),
      assets: {
        config: {
          not_found_handling: "single-page-application",
          run_worker_first: ["/api", "/api/*", "/health", "/__frontend-telemetry"],
          _headers: readFileSync("frontend/app/public/_headers", "utf8"),
        },
      },
      observability: {
        enabled: true,
        logs: { enabled: true, head_sampling_rate: 1, invocation_logs: true, persist: true },
        traces: { enabled: true, head_sampling_rate: 0.1, persist: true },
      },
    });
    expect(standIn.assetPaths.get(output.app)).toContain("/index.html");

    const site = standIn.uploads.get(output.site);
    expect(site?.bindings.filter(({ name }) => !name?.startsWith("ALCHEMY_"))).toEqual([
      { type: "assets", name: "ASSETS" },
    ]);
    expect(site?.main_module).toBeUndefined();
    expect(site).toMatchObject({
      compatibility_date: "2026-11-29",
      assets: { config: { not_found_handling: "404-page" } },
    });
    expect(standIn.assetPaths.get(output.site)).toEqual(
      expect.arrayContaining(["/index.html", "/404.html", "/docs/index.html"]),
    );

    for (const name of [output.app, output.site]) {
      expect(standIn.subdomains.get(name)).toEqual({ enabled: true, previews_enabled: false });
    }

    const appScripts = readdirSync("frontend/app/dist/client/assets")
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(`frontend/app/dist/client/assets/${file}`, "utf8"));
    expect(appScripts.some((script) => script.includes(appUrl))).toBe(true);

    const landingPage = readFileSync("frontend/public/dist/client/index.html", "utf8");
    expect(landingPage).toContain(`href="${appUrl}`);
    expect(landingPage).toContain(`rel="canonical" href="${publicSiteUrl}/"`);
  }),
  { timeout: 240_000 },
);
