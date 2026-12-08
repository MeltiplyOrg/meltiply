import { afterAll, beforeAll, expect, mock, spyOn, test as unitTest } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";
import { readFileSync, rmSync } from "node:fs";

import { apiWorkerName } from "./api-worker";
import { cloudflareStandIn } from "./cloudflare-stand-in";
import { cloudflareDnsNamePattern } from "./dns-stage";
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
    ["meltiply-frontend-dev-open-bot-98cab8d7", "meltiply-public-dev-open-bot-98cab8d7"],
    ["meltiply-frontend-pr-222", "meltiply-public-pr-222"],
  ]);
});

unitTest("keeps development Worker names distinct, valid and within 63 characters", () => {
  const owners = [
    "a_b",
    "a-b",
    "a".repeat(32),
    `${"a".repeat(31)}b`,
    `${"a".repeat(19)}-bcde`,
    `${"a".repeat(19)}_bcde`,
  ];
  const names = owners.flatMap((owner) => {
    const stage = parseStageName(`dev_${owner}`);
    return [
      frontendAppProps(stage, "api-worker", { version: "1.2.3" }).name,
      publicSiteProps(stage, {}).name,
    ];
  });
  expect(new Set(names).size).toBe(names.length);
  for (const name of names) {
    expect(name).toMatch(cloudflareDnsNamePattern);
    expect(name).not.toContain("--");
  }
});

unitTest("uses the same development stage suffix as the API Worker", () => {
  const apiName = apiWorkerName(stages.development);
  expect([appProps("development").name, publicSiteProps(stages.development, {}).name]).toEqual([
    apiName.replace("meltiply-api-", "meltiply-frontend-"),
    apiName.replace("meltiply-api-", "meltiply-public-"),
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
    VITE_APP_URL: "",
  });
});

unitTest("declares the site URLs as build inputs so ambient values cannot leak in", () => {
  const config = { appUrl: "https://app.example.test", publicSiteUrl: "https://example.test" };
  expect(
    frontendAppProps(stages.production, "api-worker", { version: "1.2.3", ...config }).env,
  ).toMatchObject({ VITE_APP_URL: config.appUrl });
  expect(publicSiteProps(stages.production, config).env).toEqual({
    APP_URL: config.appUrl,
    PUBLIC_SITE_URL: config.publicSiteUrl,
  });
  expect(publicSiteProps(stages.production, {}).env).toEqual({ APP_URL: "", PUBLIC_SITE_URL: "" });
});

unitTest("keeps loopback URLs off a deployed public site but not off a local one", () => {
  for (const url of [
    "http://localhost:5173",
    "http://App.Localhost.",
    "http://127.8.0.1",
    "http://[::1]:5173",
    "http://[::ffff:127.0.0.1]",
  ]) {
    const config = { appUrl: url, publicSiteUrl: url };
    expect(publicSiteProps(stages.development, config).env).toEqual({
      APP_URL: "",
      PUBLIC_SITE_URL: "",
    });
    expect(publicSiteProps(stages.development, config, true).env).toEqual({
      APP_URL: url,
      PUBLIC_SITE_URL: url,
    });
  }
  const hosted = "https://localhost.example.test";
  expect(publicSiteProps(stages.production, { appUrl: hosted }).env.APP_URL).toBe(hosted);
});

unitTest("keeps the public site static, sessionless and prerendered with host variables", () => {
  const props = publicSiteProps(stages.production, {});
  expect(props.sessionKVBindingName).toBe(false);
  expect(props.prerenderEnvironment).toBe("node");
  expect(props.assets).toEqual({ notFoundHandling: "404-page" });
  expect(props.astro).toEqual({ output: "static" });
});

const firstUrls = {
  appUrl: "https://app.first.example.test",
  publicSiteUrl: "https://public.first.example.test",
};
const nextAppUrl = "https://app.next.example.test";
const nextPublicSiteUrl = "https://public.next.example.test";
const ambientUrl = "https://ambient.example.test";
const loopbackUrl = "http://localhost:5173";
let declaredUrls = firstUrls;
const buildOutputs = ["frontend/app/dist", "frontend/public/dist"];
const testEnvironment = {
  APP_URL: ambientUrl,
  PUBLIC_SITE_URL: ambientUrl,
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
    const { appUrl } = declaredUrls;
    const app = yield* frontendAppResource(stage, api, { version: "1.2.3", appUrl });
    const site = yield* publicSiteResource(stage, declaredUrls);
    return { app: app.workerName, site: site.workerName };
  }),
);

const appScripts = (name: string) =>
  [...standIn.assets(name)]
    .flatMap(([path, content]) => (path.endsWith(".js") ? [content] : []))
    .join("\n");

const landingPage = (name: string) => standIn.assets(name).get("/index.html") ?? "";

test(
  "builds, uploads and rebuilds both frontends through Alchemy",
  Effect.gen(function* () {
    const output = yield* deploy(frontendsStack, { stage: "dev_openbot" });
    expect(standIn.unhandled).toEqual([]);
    expect(output).toEqual({
      app: "meltiply-frontend-dev-openbot-e52f9746",
      site: "meltiply-public-dev-openbot-e52f9746",
    });

    const app = standIn.uploads.get(output.app);
    expect(app?.bindings.filter(({ name }) => !name?.startsWith("ALCHEMY_"))).toEqual([
      { type: "service", name: "API", service: "meltiply-api-stand-in" },
      { type: "plain_text", name: "ENVIRONMENT", text: "dev_openbot" },
      { type: "plain_text", name: "VERSION", text: "1.2.3" },
      { type: "plain_text", name: "VITE_APP_URL", text: firstUrls.appUrl },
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
    expect([...standIn.assets(output.app).keys()]).toContain("/index.html");

    const site = standIn.uploads.get(output.site);
    expect(site?.bindings.filter(({ name }) => !name?.startsWith("ALCHEMY_"))).toEqual([
      { type: "plain_text", name: "APP_URL", text: firstUrls.appUrl },
      { type: "plain_text", name: "PUBLIC_SITE_URL", text: firstUrls.publicSiteUrl },
      { type: "assets", name: "ASSETS" },
    ]);
    expect(site?.main_module).toBeUndefined();
    expect(site).toMatchObject({
      compatibility_date: "2026-11-29",
      assets: { config: { not_found_handling: "404-page" } },
    });
    expect([...standIn.assets(output.site).keys()]).toEqual(
      expect.arrayContaining(["/index.html", "/404.html", "/docs/index.html"]),
    );

    for (const name of [output.app, output.site]) {
      expect(standIn.subdomains.get(name)).toEqual({ enabled: true, previews_enabled: false });
    }

    expect(appScripts(output.app)).toContain(firstUrls.appUrl);
    expect(appScripts(output.app)).not.toContain(ambientUrl);
    expect(landingPage(output.site)).toContain(`href="${firstUrls.appUrl}`);
    expect(landingPage(output.site)).toContain(
      `rel="canonical" href="${firstUrls.publicSiteUrl}/"`,
    );

    const redeploy = Effect.fn(function* (urls: typeof firstUrls) {
      declaredUrls = urls;
      standIn.uploadedNames.length = 0;
      yield* deploy(frontendsStack, { stage: "dev_openbot" });
      return standIn.uploadedNames.toSorted();
    });

    expect(yield* redeploy(firstUrls)).toEqual([]);

    const appUrlOnly = { ...firstUrls, appUrl: nextAppUrl };
    expect(yield* redeploy(appUrlOnly)).toEqual([output.app, output.site]);
    expect(appScripts(output.app)).toContain(nextAppUrl);
    expect(appScripts(output.app)).not.toContain(firstUrls.appUrl);
    expect(landingPage(output.site)).toContain(`href="${nextAppUrl}`);
    expect(landingPage(output.site)).not.toContain(firstUrls.appUrl);

    expect(yield* redeploy({ ...appUrlOnly, publicSiteUrl: nextPublicSiteUrl })).toEqual([
      output.site,
    ]);
    expect(landingPage(output.site)).toContain(`rel="canonical" href="${nextPublicSiteUrl}/"`);
    expect(landingPage(output.site)).not.toContain(firstUrls.publicSiteUrl);

    yield* redeploy({ appUrl: loopbackUrl, publicSiteUrl: nextPublicSiteUrl });
    expect(landingPage(output.site)).toContain('href="https://app.meltiply.com');
    expect(landingPage(output.site)).not.toContain(loopbackUrl);
    expect(standIn.unhandled).toEqual([]);
  }),
  { timeout: 600_000 },
);
