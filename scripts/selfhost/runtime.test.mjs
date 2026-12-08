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
