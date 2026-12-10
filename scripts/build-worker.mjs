#!/usr/bin/env node
// Bundles one Worker entry with Alchemy's Rolldown WorkerBundle and writes
// the output files to a directory. This replaces `wrangler deploy --dry-run`
// for build validation and for test-support bundles consumed by Miniflare
// harnesses. Usage: node scripts/build-worker.mjs <entry> <outdir>
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { WorkerBundle } from "@alchemy.run/cloudflare/Workers/Sources/Rolldown";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { meltiplyWorkerCompatibility } from "../infra/alchemy/worker-defaults.ts";

const [entryArg, outdirArg] = process.argv.slice(2);
if (!entryArg || !outdirArg || process.argv.length !== 4) {
  throw new TypeError("usage: node scripts/build-worker.mjs <entry> <outdir>");
}

const entry = resolve(process.cwd(), entryArg);
const output = resolve(process.cwd(), outdirArg);
const entryBase = basename(entry).replace(/\.[tj]sx?$/, "");
const pascalCased = entryBase
  .split(/[^a-zA-Z0-9]+/)
  .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
  .join("");

const program = Effect.gen(function* () {
  const bundler = yield* WorkerBundle;
  return yield* bundler.build({
    id: `${pascalCased || "Worker"}Build`,
    main: entry,
    compatibility: {
      date: meltiplyWorkerCompatibility.date,
      flags: [...meltiplyWorkerCompatibility.flags],
    },
    entry: { kind: "external" },
    stack: { name: "meltiply-build", stage: "staging" },
    extraOptions: undefined,
  });
});

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const bundle = await Effect.runPromise(Effect.provide(program, platform));
if (!bundle.files[0]?.path.endsWith(".js")) {
  throw new Error(`Alchemy emitted no JavaScript entry for ${entry}`);
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const files = [];
for (const file of bundle.files) {
  if (file.path.startsWith("/") || file.path.split("/").includes("..")) {
    throw new Error(`Unsafe Alchemy bundle path for ${entry}: ${file.path}`);
  }
  const target = resolve(output, file.path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, file.content);
  files.push(file.path);
}

const entryFile = bundle.files[0];
const namedEntry = `${entryBase}.js`;
if (basename(entryFile.path) !== namedEntry) {
  await writeFile(resolve(output, namedEntry), entryFile.content);
  files.push(namedEntry);
}

console.log(
  JSON.stringify({
    entry: namedEntry,
    files,
    hash: bundle.hash,
    outdir: output,
  }),
);
