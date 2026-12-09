#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const skippedDirectories = new Set([
  ".git",
  ".alchemy",
  ".wrangler",
  "coverage",
  "dist",
  "node_modules",
]);
const linkPattern = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

export function collectMarkdownFiles(rootDir) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skippedDirectories.has(entry.name)) walk(path.join(directory, entry.name));
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(path.join(directory, entry.name));
      }
    }
  };
  walk(rootDir);
  return files.sort((a, b) => a.localeCompare(b));
}

const externalOrAnchorOnly = (target) =>
  target.startsWith("#") || target.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(target);

export function checkDocsLinks(rootDir, files = collectMarkdownFiles(rootDir)) {
  const failures = [];
  for (const file of files) {
    const relativeFile = path.relative(rootDir, file);
    const lines = readFileSync(file, "utf8").split("\n");
    for (const [index, line] of lines.entries()) {
      for (const match of line.matchAll(linkPattern)) {
        const target = match[1];
        if (target === undefined || externalOrAnchorOnly(target)) continue;
        const pathPart = target.split("#")[0];
        if (pathPart === "") continue;
        let decoded = pathPart;
        try {
          decoded = decodeURIComponent(pathPart);
        } catch {
          failures.push(`${relativeFile}:${index + 1}: malformed link target ${target}`);
          continue;
        }
        if (!existsSync(path.resolve(path.dirname(file), decoded))) {
          failures.push(`${relativeFile}:${index + 1}: broken link to ${target}`);
        }
      }
    }
  }
  return failures;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const failures = checkDocsLinks(rootDir);
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("docs:links ok");
  }
}
