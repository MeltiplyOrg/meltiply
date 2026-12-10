#!/usr/bin/env node
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const skippedDirectories = new Set([".git", ".alchemy", ".wrangler", "dist", "node_modules"]);
const wranglerConfigPattern = /^wrangler(?:\..+)?\.(?:jsonc|json|toml)$/i;

export const guardMessage =
  "Wrangler and Terraform configuration must not be reintroduced in this repository. " +
  "Declare infrastructure in the Alchemy stack under infra/alchemy instead; see docs/alchemy.md.";

function isForbiddenConfigPath(relativePath) {
  const segments = relativePath.split(path.sep);
  const base = segments.at(-1) ?? "";
  if (segments.includes(".terraform")) return true;
  if (wranglerConfigPattern.test(base)) return true;
  return (
    /(?:\.tf(?:\.json)?|\.tfvars(?:\.json)?|\.tfplan|\.tfstate(?:\..+)?)$/i.test(base) ||
    /^backend\.hcl(?:\..+)?$/i.test(base) ||
    /^\.terraform(?:rc|lock\.hcl)?$/i.test(base)
  );
}

export function collectRepositoryFiles(rootDir) {
  const files = [];
  const visitedDirectories = new Set();
  const walk = (directory) => {
    let realDirectory;
    try {
      realDirectory = realpathSync(directory);
    } catch {
      return;
    }
    if (visitedDirectories.has(realDirectory)) return;
    visitedDirectories.add(realDirectory);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      let isDirectory = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const target = statSync(entryPath);
          isDirectory = target.isDirectory();
          isFile = target.isFile();
        } catch {
          continue;
        }
      }
      if (isDirectory) {
        if (!skippedDirectories.has(entry.name)) walk(entryPath);
      } else if (isFile) {
        files.push(entryPath);
      }
    }
  };
  walk(rootDir);
  return files.sort((a, b) => a.localeCompare(b));
}

function hasWranglerKey(value, depth = 0) {
  if (!value || depth > 4) return false;
  if (Object.hasOwn(value, "wrangler")) return true;
  return Object.values(value).some((entry) => hasWranglerKey(entry, depth + 1));
}

function declaredWranglerDependency(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (!parsed) return false;
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const group = parsed[field];
    if (group && Object.hasOwn(group, "wrangler")) return true;
  }
  if (hasWranglerKey(parsed.overrides) || hasWranglerKey(parsed.pnpm?.overrides)) return true;
  return false;
}

export function checkNoWranglerOrTerraform(rootDir, files = collectRepositoryFiles(rootDir)) {
  const failures = [];
  for (const file of files) {
    const relativePath = path.relative(rootDir, file);
    if (isForbiddenConfigPath(relativePath)) {
      failures.push(`${relativePath}: forbidden Wrangler/Terraform configuration. ${guardMessage}`);
    } else if (path.basename(file) === "package.json" && declaredWranglerDependency(file)) {
      failures.push(`${relativePath}: declares the wrangler dependency. ${guardMessage}`);
    }
  }
  return failures;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const failures = checkNoWranglerOrTerraform(rootDir);
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("no-wrangler-terraform: ok");
  }
}
