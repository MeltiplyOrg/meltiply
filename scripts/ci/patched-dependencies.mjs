import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const manifestSchema = z.object({
  patchedDependencies: z.record(z.string(), z.string()).default({}),
});
const lockSchema = z.object({ packages: z.record(z.string(), z.array(z.unknown()).min(1)) });

export function stalePatches(manifest, lock) {
  const installed = new Set(
    Object.values(lockSchema.parse(lock).packages).map((entry) => String(entry[0])),
  );
  return Object.entries(manifestSchema.parse(manifest).patchedDependencies)
    .filter(([specifier]) => !installed.has(specifier))
    .map(
      ([specifier, patch]) =>
        `${patch} no longer applies because ${specifier} is not installed; keep that exact version or port the patch`,
    );
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8").replaceAll(/,(?=\s*[\]}])/g, ""));
}

function main() {
  const violations = stalePatches(
    readJson(join(repositoryRoot, "package.json")),
    readJson(join(repositoryRoot, "bun.lock")),
  );
  if (violations.length > 0) {
    console.error(`stale patched dependencies:\n${violations.join("\n")}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
