import { globSync, readFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workflowPatterns = [".github/workflows/*.{yml,yaml}", ".github/actions/*/action.{yml,yaml}"];
const manifestPatterns = ["package.json", "{frontend,packages,workers,scripts}/*/package.json"];
const testPathPattern = /\.(?:test|spec)\.(?:sh|[cm]?[jt]sx?)$/u;
const shellTokenPattern = /"[^"]*"|'[^']*'|&&|\|\||[;|&()]|[^\s"';|&()]+/gu;
const separators = new Set(["&&", "||", ";", "|", "&", "(", ")"]);

function shellReferences(script, workingDirectory) {
  const references = [];
  let shellDirectory = workingDirectory;
  for (const line of script.replaceAll(/\\\r?\n/gu, " ").split("\n")) {
    let commandDirectory = shellDirectory;
    let previous = "";
    for (const raw of line.match(shellTokenPattern) ?? []) {
      const token = raw.replaceAll(/^["']|["']$/gu, "");
      if (separators.has(token)) commandDirectory = shellDirectory;
      else if (previous === "cd") {
        shellDirectory = posix.join(shellDirectory, token);
        commandDirectory = shellDirectory;
      } else if (previous === "--cwd") commandDirectory = posix.join(shellDirectory, token);
      else if (testPathPattern.test(token) && !token.includes("$")) {
        references.push(posix.join(commandDirectory, token));
      }
      previous = token;
    }
  }
  return references;
}

function workflowReferences(source) {
  return source
    .split(/\n(?=\s*- (?:name|uses|run|id|if):)/u)
    .flatMap((step) =>
      shellReferences(step, step.match(/^[\s-]*working-directory:\s*(\S+)/mu)?.[1] ?? "."),
    );
}

export function missingTestReferences(root) {
  const read = (file) => readFileSync(resolve(root, file), "utf8");
  const references = [
    ...globSync(workflowPatterns, { cwd: root }).map((file) => [
      file,
      workflowReferences(read(file)),
    ]),
    ...globSync(manifestPatterns, { cwd: root }).map((file) => [
      file,
      Object.values(JSON.parse(read(file)).scripts ?? {}).flatMap((script) =>
        shellReferences(script, posix.dirname(file)),
      ),
    ]),
  ];
  return references.flatMap(([file, paths]) =>
    paths
      .filter((path) => globSync(path, { cwd: root }).length === 0)
      .map((path) => `${file}: ${path} matches no file; name the current test file or drop it`),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const missing = missingTestReferences(repositoryRoot);
  if (missing.length > 0) {
    console.error(missing.join("\n"));
    process.exit(1);
  }
}
