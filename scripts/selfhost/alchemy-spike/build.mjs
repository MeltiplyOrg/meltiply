import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { WorkerBundle } from "@alchemy.run/cloudflare/Workers/Sources/Rolldown";

const root = resolve(import.meta.dirname, "../../..");
const outdir = resolve(root, "dist/alchemy-spike");
const compatibility = { date: "2026-11-29", flags: ["nodejs_compat"] };
const contentBytes = (content) =>
  ArrayBuffer.isView(content) ? content.byteLength : Buffer.byteLength(content, "utf8");

export async function buildSpikeBundles() {
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
  const program = Effect.gen(function* () {
    const bundler = yield* WorkerBundle;
    const shared = {
      compatibility,
      stack: { name: "meltiply-spike", stage: "dev_openbot" },
      extraOptions: undefined,
    };
    const asyncBundle = yield* bundler.build({
      ...shared,
      id: "AsyncSpike",
      main: resolve(root, "scripts/selfhost/alchemy-spike/async-entry.js"),
      entry: { kind: "external" },
    });
    const effectBundle = yield* bundler.build({
      ...shared,
      id: "EffectSpike",
      main: resolve(root, "scripts/selfhost/alchemy-spike/effect-entry.js"),
      entry: {
        kind: "effect",
        exports: {
          SpikeEffectDurableObject: {
            kind: "durableObject",
            constructor: Effect.never,
            services: undefined,
          },
          SpikeWorkflow: { kind: "workflow", make: undefined },
        },
      },
    });
    return { asyncBundle, effectBundle };
  });
  const bundles = await Effect.runPromise(Effect.provide(program, platform));
  const written = {};
  for (const [name, bundle] of Object.entries(bundles)) {
    const directory = resolve(outdir, name);
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true });
    written[name] = [];
    for (const file of bundle.files) {
      const target = resolve(directory, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content);
      written[name].push({ path: file.path, bytes: contentBytes(file.content), hash: file.hash });
    }
  }
  await writeFile(
    resolve(outdir, "manifest.json"),
    JSON.stringify({ compatibility, written }, null, 2),
  );
  return { compatibility, written };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(await buildSpikeBundles(), null, 2));
}
