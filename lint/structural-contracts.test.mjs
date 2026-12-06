import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { parseJsonc } from "../scripts/lib/jsonc.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const excludedDirs = new Set(["node_modules", "dist", "generated", ".astro", ".wrangler"]);

const previewConfigSchema = z.object({
  d1_databases: z.array(z.unknown()).optional(),
  durable_objects: z.object({ bindings: z.array(z.unknown()).optional() }).optional(),
  hyperdrive: z.array(z.unknown()).optional(),
  kv_namespaces: z.array(z.unknown()).optional(),
  queues: z
    .object({
      consumers: z.array(z.unknown()).optional(),
      producers: z.array(z.unknown()).optional(),
    })
    .optional(),
  r2_buckets: z.array(z.unknown()).optional(),
  send_email: z.array(z.unknown()).optional(),
  services: z.array(z.unknown()).optional(),
  vars: z.record(z.string(), z.unknown()).optional(),
  workflows: z.array(z.unknown()).optional(),
});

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
  const config = previewConfigSchema.parse(
    parseJsonc(
      readFileSync(join(repositoryRoot, "frontend/app/wrangler.ui-preview.jsonc"), "utf8"),
    ),
  );
  assert.deepEqual(
    config.services ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare services",
  );
  assert.deepEqual(
    config.hyperdrive ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare hyperdrive",
  );
  assert.deepEqual(
    config.r2_buckets ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare r2_buckets",
  );
  assert.deepEqual(
    config.d1_databases ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare d1_databases",
  );
  assert.deepEqual(
    config.kv_namespaces ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare kv_namespaces",
  );
  assert.deepEqual(
    config.queues?.producers ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare queue producers",
  );
  assert.deepEqual(
    config.queues?.consumers ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare queue consumers",
  );
  assert.deepEqual(
    config.durable_objects?.bindings ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare durable_objects",
  );
  assert.deepEqual(
    config.send_email ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare send_email",
  );
  assert.deepEqual(
    config.workflows ?? [],
    [],
    "wrangler.ui-preview.jsonc must not declare workflows",
  );
  const vars = config.vars ?? {};
  assert.equal(vars.APP_URL, undefined, "wrangler.ui-preview.jsonc must not set APP_URL");
  for (const key of Object.keys(vars)) {
    assert.ok(
      !/(?:SECRET|TOKEN|KEY|PASSWORD|DSN|URL)/i.test(key),
      `wrangler.ui-preview.jsonc must not expose sensitive var ${key}`,
    );
  }
});

test("publication trace carriers survive every asynchronous boundary", () => {
  const relay = readFileSync(join(repositoryRoot, "workers/automation/src/outbox.ts"), "utf8");
  const consumer = readFileSync(join(repositoryRoot, "workers/automation/src/index.ts"), "utf8");
  const providerHttp = readFileSync(join(repositoryRoot, "packages/providers/src/http.ts"), "utf8");
  const traceHelpers = readFileSync(
    join(repositoryRoot, "workers/automation/src/trace.ts"),
    "utf8",
  );
  const replyWorkflow = readFileSync(
    join(repositoryRoot, "workers/automation/src/messages.ts"),
    "utf8",
  );
  const selfhostCompose = readFileSync(join(repositoryRoot, "compose.selfhost.yml"), "utf8");
  for (const [name, source, pattern] of [
    ["outbox relay", relay, /continueTraceContext/],
    ["outbox relay", relay, /traceparent/],
    ["queue consumer", consumer, /rotateQueueTrace/],
    ["queue trace helper", traceHelpers, /continueTraceContext/],
    ["provider HTTP", providerHttp, /headers\.set\("traceparent"/],
    ["reply workflow carrier", replyWorkflow, /traceparent: message\.traceparent/],
    ["self-host Tempo profile", selfhostCompose, /^  tempo:$/m],
  ]) {
    assert.match(source, pattern, `${name} must preserve or propagate the W3C trace carrier`);
  }
});
