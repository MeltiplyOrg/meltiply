import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseJsonc } from "../lib/jsonc.mjs";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => readFile(resolve(root, path), "utf8");
const lock = JSON.parse(await read("scripts/selfhost/package-lock.json"));

test("the self-host image installs only the pre-releases ADR 0003 excepts", () => {
  const preReleases = Object.entries(lock.packages)
    .filter(([path, entry]) => path && !entry.dev && entry.version?.includes("-"))
    .map(([path]) => path.split("node_modules/").at(-1));
  assert.deepEqual(
    preReleases,
    ["miniflare", "youch"],
    "Change the exception and this list together",
  );
});

test("the pinned workerd supports every self-hosted compatibility date", async () => {
  const { version } = lock.packages["node_modules/workerd"];
  const [, year, month, day] = version.match(/^\d+\.(\d{4})(\d{2})(\d{2})\./);
  for (const path of [
    "frontend/app/wrangler.jsonc",
    "workers/api/wrangler.jsonc",
    "workers/automation/wrangler.jsonc",
    "workers/state/wrangler.jsonc",
  ]) {
    const { compatibility_date: date } = parseJsonc(await read(path), path);
    assert.ok(
      date <= `${year}-${month}-${day}`,
      `${path} needs ${date}; upgrade miniflare in scripts/selfhost/package.json`,
    );
  }
});

test("only the runtime adapter of the self-host image imports Miniflare", async () => {
  const dockerfile = await read("scripts/selfhost/Dockerfile");
  const shipped = dockerfile.match(/scripts\/selfhost\/[\w-]+\.mjs(?= )/g);
  const importers = [];
  for (const path of new Set(shipped))
    if (/from "miniflare"/.test(await read(path))) importers.push(path);
  assert.deepEqual(importers, ["scripts/selfhost/runtime.mjs"]);
});

test("the OAuth connection smoke loads the state bundle Wrangler emits", async () => {
  const stateConfig = parseJsonc(
    await read("workers/state/wrangler.jsonc"),
    "workers/state/wrangler.jsonc",
  );
  const expected = `workers/state/dist/${basename(stateConfig.main, ".ts")}.js`;
  const smoke = await read("scripts/selfhost/oauth-connection-check.ts");
  assert.ok(
    smoke.includes(`scriptPath: "${expected}"`),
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

test("the self-host automation adapter composes the shared application handler", async () => {
  const source = await read("scripts/selfhost/automation.ts");
  assert.match(source, /createAutomationHandler\(\)/);
  assert.match(source, /extends WorkerEntrypoint<AutomationEnv>/);
  assert.doesNotMatch(source, /extends AutomationEntrypoint/);
});
