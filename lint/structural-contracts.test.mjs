import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseJsonc } from "../scripts/lib/jsonc.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const excludedDirs = new Set(["node_modules", "dist", "generated", ".astro", ".wrangler"]);

function collectSourceFiles(root, files = []) {
  for (const entry of readdirSync(root)) {
    if (excludedDirs.has(entry)) continue;
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      collectSourceFiles(path, files);
    } else if (
      /\.[cm]?tsx?$/.test(entry) &&
      !entry.includes(".test.") &&
      !entry.includes(".spec.")
    ) {
      files.push(path);
    }
  }
  return files;
}

function collectIdentifiers(pattern) {
  const occurrences = new Map();
  for (const workspace of ["packages", "workers", "frontend"]) {
    for (const file of collectSourceFiles(join(repositoryRoot, workspace))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(pattern)) {
        const id = match[1];
        const sites = occurrences.get(id) ?? [];
        sites.push(relative(repositoryRoot, file));
        occurrences.set(id, sites);
      }
    }
  }
  return [...occurrences.entries()].filter(([, sites]) => sites.length > 1);
}

test("Data.TaggedError tags are unique across packages, workers, and frontend", () => {
  const duplicates = collectIdentifiers(/Data\.TaggedError\(\s*["']([^"']+)["']\s*\)/g);
  assert.deepEqual(
    duplicates,
    [],
    `Duplicate Data.TaggedError tags found: ${JSON.stringify(duplicates)}`,
  );
});

test("Context.Service identifiers are unique across packages, workers, and frontend", () => {
  const duplicates = collectIdentifiers(
    /Context\.Service<[\s\S]*?>\(\)\(\s*["']([^"']+)["']\s*\)/g,
  );
  assert.deepEqual(
    duplicates,
    [],
    `Duplicate Context.Service identifiers found: ${JSON.stringify(duplicates)}`,
  );
});

test("frontend globals.css declares @layer ui-sdk before Tailwind import", () => {
  const css = readFileSync(join(repositoryRoot, "frontend/app/src/app/globals.css"), "utf8");
  const uiSdkLayerIndex = css.indexOf("@layer ui-sdk;");
  const tailwindImportIndex = css.indexOf('@import "tailwindcss";');
  assert.ok(uiSdkLayerIndex >= 0, "globals.css must declare `@layer ui-sdk;`");
  assert.ok(tailwindImportIndex >= 0, 'globals.css must import `"tailwindcss"`');
  assert.ok(
    uiSdkLayerIndex < tailwindImportIndex,
    '`@layer ui-sdk;` must precede `@import "tailwindcss";` so shared utilities win over UI SDK defaults',
  );
});

test("wrangler.ui-preview.jsonc remains isolated with no backend bindings or secrets", () => {
  const config = parseJsonc(
    readFileSync(join(repositoryRoot, "frontend/app/wrangler.ui-preview.jsonc"), "utf8"),
  );
  const forbiddenBindings = [
    "services",
    "hyperdrive",
    "r2_buckets",
    "d1_databases",
    "kv_namespaces",
    "queues",
    "durable_objects",
    "send_email",
    "workflows",
  ];
  for (const key of forbiddenBindings) {
    const value = config[key];
    const empty =
      value === undefined ||
      (Array.isArray(value) && value.length === 0) ||
      (typeof value === "object" && value !== null && Object.keys(value).length === 0);
    assert.ok(empty, `wrangler.ui-preview.jsonc must not declare ${key}`);
  }
  const vars = config.vars ?? {};
  assert.equal(vars.APP_URL, undefined, "wrangler.ui-preview.jsonc must not set APP_URL");
  for (const key of Object.keys(vars)) {
    assert.ok(
      !/(?:SECRET|TOKEN|KEY|PASSWORD|DSN|URL)/i.test(key),
      `wrangler.ui-preview.jsonc must not expose sensitive var ${key}`,
    );
  }
});
