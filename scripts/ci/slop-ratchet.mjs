import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(fileURLToPath(import.meta.url), "../../..");
const bin = (name) => join(repositoryRoot, "node_modules/.bin", name);
const maxOutputBytes = 512 * 1024 * 1024;
const sharedConfiguration = [
  "oxlint.ratchet.config.ts",
  "lint/anti-slop",
  "lint/audit/ignore-patterns.ts",
  ".aislop",
];

function git(...args) {
  return execFileSync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: maxOutputBytes,
  });
}

function report(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: maxOutputBytes,
    env: { ...process.env, DO_NOT_TRACK: "1", AISLOP_NO_TELEMETRY: "1" },
  });
  const start = result.stdout?.indexOf("{") ?? -1;
  if (start < 0) {
    throw new Error(`${command} produced no report: ${result.stderr || result.error?.message}`);
  }
  return JSON.parse(result.stdout.slice(start));
}

const scanners = {
  code(cwd) {
    const paths = ["packages", "workers", "frontend", "scripts", "lint"];
    const { diagnostics } = report(
      bin("effect-tsgo"),
      ["oxlint", "-c", "oxlint.ratchet.config.ts", "-f", "json", ...paths],
      cwd,
    );
    return diagnostics.map((finding) => ({
      rule: finding.code ?? "parse",
      file: finding.filename,
      line: finding.labels?.[0]?.span.line ?? 0,
      detail: "",
      message: finding.message,
    }));
  },
  slop(cwd) {
    const { diagnostics } = report(bin("aislop"), ["ci", "."], cwd);
    return diagnostics.map((finding) => ({
      rule: finding.rule,
      file: finding.filePath,
      line: finding.line,
      detail: finding.rule === "security/vulnerable-dependency" ? finding.message : "",
      message: finding.message,
    }));
  },
};

export function parseRenames(nameStatus) {
  const fields = nameStatus.split("\0");
  const renames = new Map();
  for (let index = 0; index < fields.length - 1; index += 2) {
    if (fields[index].startsWith("R")) {
      renames.set(fields[index + 1], fields[index + 2]);
      index += 1;
    }
  }
  return renames;
}

export function newFindings(base, head, renames) {
  const key = (finding, file) => JSON.stringify([finding.rule, file, finding.detail]);
  const allowed = new Map();
  for (const finding of base) {
    const id = key(finding, renames.get(finding.file) ?? finding.file);
    allowed.set(id, (allowed.get(id) ?? 0) + 1);
  }
  const found = Map.groupBy(head, (finding) => key(finding, finding.file));
  return [...found].flatMap(([id, findings]) =>
    findings.length > (allowed.get(id) ?? 0) ? findings : [],
  );
}

function scanCommit(commit, scan) {
  const directory = mkdtempSync(join(tmpdir(), "slop-ratchet-"));
  try {
    const archive = join(directory, "base.tar");
    git("archive", "--output", archive, commit);
    execFileSync("tar", ["-xf", archive, "-C", directory]);
    rmSync(archive);
    for (const path of sharedConfiguration) {
      cpSync(join(repositoryRoot, path), join(directory, path), { recursive: true });
    }
    symlinkSync(join(repositoryRoot, "node_modules"), join(directory, "node_modules"));
    return scan(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function run(name, reference) {
  const scan = scanners[name];
  if (!scan) throw new TypeError("usage: slop-ratchet.mjs code|slop");
  const base = git("merge-base", reference, "HEAD").trim();
  const renames = parseRenames(git("diff", "--name-status", "--find-renames", "-z", base));
  const added = newFindings(scanCommit(base, scan), scan(repositoryRoot), renames);
  for (const { file, line, rule, message } of added) {
    process.stderr.write(`${file}:${line} ${rule} ${message}\n`);
  }
  process.stdout.write(`${added.length} findings in rule and file pairs that grew since ${base}\n`);
  if (added.length > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run(process.argv[2], process.env.RATCHET_BASE || "origin/master");
}
