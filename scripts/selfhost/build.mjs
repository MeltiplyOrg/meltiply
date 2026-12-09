import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { WorkerBundle } from "@alchemy.run/cloudflare/Workers/Sources/Rolldown";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { parseJsonc } from "../lib/jsonc.mjs";
import {
  workloadBindingNames,
  workloadNames,
  workloadSettings,
} from "../../workers/automation/src/queue-workloads.ts";

const root = resolve(import.meta.dirname, "../..");
const output = resolve(root, "dist/selfhost");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const automation = parseJsonc(
  await readFile(resolve(root, "workers/automation/wrangler.jsonc"), "utf8"),
);
const queues = {};
for (const producer of automation.queues.producers) {
  const workload = workloadNames.find((name) => workloadBindingNames[name] === producer.binding);
  if (!workload) throw new Error(`Missing queue policy for ${producer.binding}`);
  const { batchSize, maxRetries, retryDelay } = workloadSettings(workload);
  queues[producer.queue.replace(/-staging$/, "-selfhost")] = {
    binding: producer.binding,
    maxBatchSize: batchSize,
    maxRetries,
    retryDelay,
    deadLetterQueue: producer.queue.replace(/-staging$/, "-selfhost-dlq"),
  };
}
await writeFile(resolve(output, "queues.json"), JSON.stringify(queues));

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const stack = { name: "meltiply-selfhost", stage: "selfhost" };
const contentBytes = (content) =>
  ArrayBuffer.isView(content) ? content.byteLength : Buffer.byteLength(content, "utf8");

async function buildWorker(name, entry, compatibility) {
  const program = Effect.gen(function* () {
    const bundler = yield* WorkerBundle;
    return yield* bundler.build({
      id: `Selfhost${name[0].toUpperCase()}${name.slice(1)}`,
      main: resolve(root, entry),
      compatibility,
      entry: { kind: "external" },
      stack,
      extraOptions: undefined,
    });
  });
  const bundle = await Effect.runPromise(Effect.provide(program, platform));
  if (!bundle.files[0]?.path.endsWith(".js"))
    throw new Error(`Alchemy emitted no JavaScript entry for ${name}`);
  const directory = resolve(output, name);
  await mkdir(directory, { recursive: true });
  const files = [];
  for (const file of bundle.files) {
    if (file.path.startsWith("/") || file.path.split("/").includes(".."))
      throw new Error(`Unsafe Alchemy bundle path for ${name}: ${file.path}`);
    const target = resolve(directory, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content);
    files.push({ path: file.path, bytes: contentBytes(file.content), hash: file.hash });
  }
  return { bundle, files };
}

const metadata = {};
for (const [name, entry] of Object.entries({
  api: "scripts/selfhost/api.ts",
  automation: "scripts/selfhost/automation.ts",
  state: "workers/state/src/selfhost.ts",
  bindings: "scripts/selfhost/bindings.ts",
  diagnostics: "scripts/selfhost/diagnostics.ts",
  frontend: "frontend/app/src/worker.ts",
})) {
  const sourcePath =
    name === "frontend"
      ? "frontend/app/wrangler.jsonc"
      : `workers/${["bindings", "diagnostics"].includes(name) ? "automation" : name}/wrangler.jsonc`;
  const source = parseJsonc(await readFile(resolve(root, sourcePath), "utf8"));
  const compatibility = {
    date: source.compatibility_date,
    flags: source.compatibility_flags ?? [],
  };
  const { bundle, files } = await buildWorker(name, entry, compatibility);
  metadata[name] = {
    entry: bundle.files[0].path,
    compatibilityDate: compatibility.date,
    compatibilityFlags: compatibility.flags,
    files,
    hash: bundle.hash,
  };
}
await writeFile(resolve(output, "metadata.json"), JSON.stringify(metadata));
await writeFile(
  resolve(output, "reporting.json"),
  JSON.stringify({
    host: (process.env.REPORTING_POSTHOG_HOST || "").trim(),
    project_token: (process.env.REPORTING_POSTHOG_PROJECT_TOKEN || "").trim(),
  }),
);
await cp(resolve(root, "frontend/app/dist/client"), resolve(output, "app"), { recursive: true });
