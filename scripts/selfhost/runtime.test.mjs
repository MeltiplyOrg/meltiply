import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => readFile(resolve(root, path), "utf8");

test("the self-host runtime resolves through the main Bun workspace with one lock", async () => {
  const rootManifest = JSON.parse(await read("package.json"));
  assert.ok(
    rootManifest.workspaces.includes("scripts/selfhost"),
    "scripts/selfhost must be a Bun workspace member",
  );
  assert.equal(
    existsSync(resolve(root, "scripts/selfhost/package-lock.json")),
    false,
    "the self-host runtime must not carry an independently edited lockfile",
  );
  const manifest = JSON.parse(await read("scripts/selfhost/package.json"));
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    assert.equal(version, "catalog:", `${name} must resolve from the root catalog`);
  }
  assert.equal(manifest.devDependencies.effect, rootManifest.devDependencies.effect);
  const dockerfile = await read("scripts/selfhost/Dockerfile");
  assert.match(dockerfile, /find node_modules\/@img -maxdepth 1 -name "\*musl\*"/);
  assert.match(dockerfile, /find node_modules -type d -name "@types" -prune/);
});

test("the pinned workerd supports the self-hosted compatibility date", async () => {
  const { meltiplyWorkerCompatibility } = await import("../../infra/alchemy/worker-defaults.ts");
  const rootManifest = JSON.parse(await read("package.json"));
  const version = rootManifest.overrides["@alchemy.run/cloudflare-runtime"].workerd;
  const [, year, month, day] = version.match(/^\d+\.(\d{4})(\d{2})(\d{2})\./);
  const date = meltiplyWorkerCompatibility.date;
  assert.ok(
    date <= `${year}-${month}-${day}`,
    `self-hosted workers need ${date}; upgrade the miniflare catalog entry in package.json`,
  );
});

test("only the runtime adapter of the self-host image imports Miniflare", async () => {
  const dockerfile = await read("scripts/selfhost/Dockerfile");
  const shipped = dockerfile.match(/scripts\/selfhost\/[\w-]+\.mjs(?= )/g);
  const importers = [];
  for (const path of new Set(shipped))
    if (/from "miniflare"/.test(await read(path))) importers.push(path);
  assert.deepEqual(importers, ["scripts/selfhost/runtime.mjs"]);
});

test("the OAuth connection smoke loads the state bundle the build emits", async () => {
  const statePackage = JSON.parse(await read("workers/state/package.json"));
  const buildEntry = statePackage.scripts.build.match(/(\S+\.ts)/)?.[1];
  assert.ok(buildEntry, "state build script must name its entry");
  const expected = `workers/state/dist/${basename(buildEntry, ".ts")}.js`;
  const smoke = await read("scripts/selfhost/oauth-connection-check.ts");
  assert.ok(
    smoke.includes(`workerBundleModules("${expected}")`),
    `oauth-connection-check.ts must load ${expected}`,
  );
});

test("the runtime loads every Alchemy bundle chunk with the entry first", async () => {
  const { alchemyModuleFiles } = await import("./runtime.mjs");
  const modules = alchemyModuleFiles("/dist/selfhost", "api", {
    entry: "api.js",
    files: [
      { path: "api.js" },
      { path: "z-chunk.js" },
      { path: "api.js.map" },
      { path: "a-chunk.js" },
    ],
  });
  assert.deepEqual(modules, [
    { type: "ESModule", path: "/dist/selfhost/api/api.js" },
    { type: "ESModule", path: "/dist/selfhost/api/a-chunk.js" },
    { type: "ESModule", path: "/dist/selfhost/api/z-chunk.js" },
  ]);
  assert.throws(
    () => alchemyModuleFiles("/dist/selfhost", "api", { entry: "missing.js", files: [] }),
    /Missing api Alchemy entry/,
  );
});

test("the self-host image uses Alchemy Rolldown artifacts instead of Wrangler dry-runs", async () => {
  const build = await read("scripts/selfhost/build.mjs");
  assert.match(build, /@alchemy\.run\/cloudflare\/Workers\/Sources\/Rolldown/);
  assert.match(build, /entry: \{ kind: "external" \}/);
  assert.match(build, /files\.push\(\{ path: file\.path, bytes:/);
  assert.doesNotMatch(build, /wrangler deploy|--dry-run|spawnSync/);

  const runtime = await read("scripts/selfhost/runtime.mjs");
  assert.match(runtime, /modulesRoot: resolve\(dist, name\)/);
  assert.match(runtime, /modules: alchemyModuleFiles\(dist, name, built\)/);
  assert.doesNotMatch(runtime, /scriptPath: resolve\(dist, name/);
});

test("the self-host runtime binds the asset Workflow beside the reply Workflow", async () => {
  const runtime = await read("scripts/selfhost/runtime.mjs");
  assert.match(runtime, /meltiply-asset-selfhost/);
  assert.match(runtime, /className: "AssetWorkflow"/);
  assert.match(runtime, /ASSET_WORKFLOW: \{ \.\.\.assetWorkflow, scriptName: "automation" \}/);
  const automation = await read("scripts/selfhost/automation.ts");
  assert.match(automation, /export \{ AssetWorkflow, ReplyWorkflow \}/);
});

test("the self-host automation adapter composes the shared application handler", async () => {
  const source = await read("scripts/selfhost/automation.ts");
  assert.match(source, /createAutomationHandler\(\)/);
  assert.match(source, /extends WorkerEntrypoint<AutomationEnv>/);
  assert.doesNotMatch(source, /extends AutomationEntrypoint/);
});
