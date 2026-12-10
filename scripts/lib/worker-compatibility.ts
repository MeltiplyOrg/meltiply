import { readdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { z } from "zod";

import { meltiplyWorkerCompatibility } from "../../infra/alchemy/worker-defaults.ts";

const isoDate = z.iso.date();

export function workerCompatibilityDate(): string {
  const override = process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE;
  if (override !== undefined) {
    const parsed = isoDate.safeParse(override);
    if (!parsed.success) {
      throw new TypeError("MELTIPLY_WORKER_COMPATIBILITY_DATE must be an ISO calendar date");
    }
    return parsed.data;
  }
  return meltiplyWorkerCompatibility.date;
}

// Miniflare only loads the modules it is told about: a Rolldown bundle's
// entry imports sibling chunks (for example rolldown-runtime) by relative
// path, so every emitted .js file must be listed, entry first.
export async function workerBundleModules(entryPath: string) {
  const absoluteEntry = resolve(entryPath);
  const directory = dirname(absoluteEntry);
  const entry = basename(absoluteEntry);
  const chunks = (await readdir(directory))
    .filter((file) => file !== entry && file.endsWith(".js"))
    .sort();
  return [absoluteEntry, ...chunks.map((file) => resolve(directory, file))].map((path) => ({
    type: "ESModule" as const,
    path,
  }));
}
