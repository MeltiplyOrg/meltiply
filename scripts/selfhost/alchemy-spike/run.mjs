import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { buildSpikeBundles } from "./build.mjs";

const root = resolve(import.meta.dirname, "../../..");
const compatibility = { date: "2026-11-29", flags: ["nodejs_compat"] };

function moduleFiles(scriptPath) {
  const directory = dirname(scriptPath);
  const entry = basename(scriptPath);
  const ordered = [entry];
  for (const file of readdirSync(directory).sort()) {
    if (file !== entry && file.endsWith(".js")) ordered.push(file);
  }
  return ordered.map((file) => ({ type: "ESModule", path: resolve(directory, file) }));
}

function spikeWorker(name, scriptPath, kind) {
  const queue = `${name}-queue`;
  const durableClass = kind === "effect" ? "SpikeEffectDurableObject" : "SpikeDurableObject";
  return {
    name,
    modulesRoot: dirname(scriptPath),
    modules: moduleFiles(scriptPath),
    compatibilityDate: compatibility.date,
    compatibilityFlags: compatibility.flags,
    r2Buckets: { SPIKE_R2: `${name}-assets` },
    queueProducers: { SPIKE_QUEUE: queue },
    queueConsumers: { [queue]: { maxBatchSize: 1, maxBatchTimeout: 0.05, maxRetries: 1 } },
    durableObjects: { SPIKE_DO: { className: durableClass, useSQLite: true } },
    workflows: { SPIKE_WORKFLOW: { name: `${name}-workflow`, className: "SpikeWorkflow" } },
    hyperdrives: {
      DB_SYSTEM:
        process.env.SPIKE_POSTGRES_URL ?? "postgres://postgres:postgres@127.0.0.1:1/postgres",
    },
    bindings: {
      ALCHEMY_PHASE: "runtime",
      ALCHEMY_WORKER_NAME: name,
      ALCHEMY_STACK_NAME: "meltiply-spike",
      ALCHEMY_STAGE: "dev_openbot",
      ALCHEMY_CLOUDFLARE_ACCOUNT_ID: "selfhost",
    },
  };
}

async function probe(worker, label) {
  const response = await worker.fetch("http://spike/probe");
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { parseError: text.slice(0, 1000) };
  }
  return { label, status: response.status, body };
}

export async function runSpike() {
  await buildSpikeBundles();
  const data = await mkdtemp(resolve(tmpdir(), "meltiply-alchemy-spike-"));
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: {},
      logRequests: false,
      telemetry: { enabled: false },
      resourcePersistencePath: resolve(data, "resources"),
      workers: [
        spikeWorker(
          "async-spike",
          resolve(root, "dist/alchemy-spike/asyncBundle/async-entry.js"),
          "async",
        ),
        spikeWorker(
          "effect-spike",
          resolve(root, "dist/alchemy-spike/effectBundle/effect-entry.js"),
          "effect",
        ),
      ],
    }),
  );
  try {
    await runtime.ready;
    const results = [];
    for (const name of ["async-spike", "effect-spike"]) {
      const worker = await runtime.getWorker(name);
      results.push(await probe(worker, name));
    }
    return { miniflare: "5.20261129.0-beta", compatibility, results };
  } finally {
    await runtime.dispose();
    await rm(data, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(await runSpike(), null, 2));
}
