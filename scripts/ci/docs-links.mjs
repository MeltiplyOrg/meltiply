#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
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
const inlineLinkPattern = /!?\[[^\]]*\]\(\s*(<[^>\s]+>|[^\s)]+)(?:\s+"[^"]*")?\s*\)/g;
const referenceLinkPattern = /^[ \t]{0,3}\[[^\]]+\]:[ \t]*(<[^>\s]+>|\S+)/gm;

export function collectMarkdownFiles(rootDir) {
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
      } else if (isFile && entry.name.endsWith(".md")) {
        files.push(entryPath);
      }
    }
  };
  walk(rootDir);
  return files.sort((a, b) => a.localeCompare(b));
}

const externalOrAnchorOnly = (target) =>
  target.startsWith("#") || target.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(target);

function unwrapAngleTarget(target) {
  return target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;
}

export function checkDocsLinks(rootDir, files = collectMarkdownFiles(rootDir)) {
  const failures = [];
  for (const file of files) {
    const relativeFile = path.relative(rootDir, file);
    const content = readFileSync(file, "utf8");
    const check = (rawTarget, index) => {
      const target = unwrapAngleTarget(rawTarget);
      if (externalOrAnchorOnly(target)) return;
      const pathPart = target.split("#")[0];
      if (pathPart === "") return;
      const line = content.slice(0, index).split("\n").length;
      let decoded = pathPart;
      try {
        decoded = decodeURIComponent(pathPart);
      } catch {
        failures.push(`${relativeFile}:${line}: malformed link target ${target}`);
        return;
      }
      if (!existsSync(path.resolve(path.dirname(file), decoded))) {
        failures.push(`${relativeFile}:${line}: broken link to ${target}`);
      }
    };
    for (const match of content.matchAll(inlineLinkPattern)) {
      if (match[1] !== undefined) check(match[1], match.index);
    }
    for (const match of content.matchAll(referenceLinkPattern)) {
      if (match[1] !== undefined) check(match[1], match.index);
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
