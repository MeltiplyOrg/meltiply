#!/usr/bin/env node
// Serves the isolated UI-preview worker and its built assets through
// Miniflare. This replaces serving the preview through the Wrangler CLI:
// the Alchemy bundle script produces the worker, this script only hosts it.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { Miniflare, convertV4MiniflareOptions } from "miniflare";

import { meltiplyWorkerCompatibility } from "../../../infra/alchemy/worker-defaults.ts";

export function previewWorkerOptions({ assetsDirectory, bundlePath }) {
  return {
    name: "meltiply-ui-preview",
    modulesRoot: resolve(bundlePath, ".."),
    modules: [{ type: "ESModule", path: resolve(bundlePath) }],
    compatibilityDate: meltiplyWorkerCompatibility.date,
    compatibilityFlags: [],
    assets: {
      directory: resolve(assetsDirectory),
      binding: "ASSETS",
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      assetConfig: { not_found_handling: "single-page-application" },
    },
  };
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag !== "--bundle" && flag !== "--assets" && flag !== "--port") {
      throw new TypeError(`unexpected argument: ${flag}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new TypeError(`${flag} requires a value`);
    values[flag.slice(2)] = value;
    index += 1;
  }
  return {
    assetsDirectory: values.assets ?? "frontend/app/dist/ui-preview",
    bundlePath: values.bundle ?? "frontend/app/dist/ui-preview-worker/worker.js",
    port: Number(values.port ?? 4173),
  };
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new TypeError("--port must be a valid TCP port");
  }
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: options.port,
      telemetry: { enabled: false },
      workers: [previewWorkerOptions(options)],
    }),
  );
  await runtime.ready;
  const stop = async () => {
    await runtime.dispose();
    process.exit(0);
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
  console.log(`ui-preview serving on http://127.0.0.1:${options.port}`);
  await new Promise(() => {});
}
