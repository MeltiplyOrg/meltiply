#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const skillsRoot = join(repositoryRoot, ".agents", "skills");

const pack = "Essential-kit/skills";
const packRef = "c4ab13ac0cc2dd236adbe2d1830eb41dacbff6cf";
const skillsCli = "skills@1.7.4";
const agent = "opencode";

const managedSkills = [
  "handoff",
  "optimize",
  "pr",
  "research",
  "simplify",
  "to-tickets",
  "writing-for-agents",
];

const contextNames = [
  ["GLOSSARY-FORMAT.md", "CONTEXT-FORMAT.md"],
  ["GLOSSARY-MAP.md", "CONTEXT-MAP.md"],
  ["GLOSSARY.md", "CONTEXT.md"],
];

async function* walkFiles(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(path);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

async function applyContextNames(directory) {
  for (const skill of managedSkills) {
    const skillDirectory = join(directory, skill);
    for await (const file of walkFiles(skillDirectory)) {
      const source = await readFile(file, "utf8");
      let updated = source;
      for (const [from, to] of contextNames) {
        updated = updated.replaceAll(from, to);
      }
      if (updated !== source) {
        await writeFile(file, updated);
      }
    }
    const glossaryFormat = join(skillDirectory, "GLOSSARY-FORMAT.md");
    if (existsSync(glossaryFormat)) {
      await rename(glossaryFormat, join(skillDirectory, "CONTEXT-FORMAT.md"));
    }
  }
}

function installPack(directory) {
  const args = ["--yes", skillsCli, "add", `${pack}#${packRef}`, "-a", agent, "-y"];
  for (const skill of managedSkills) {
    args.push("-s", skill);
  }
  try {
    execFileSync("npx", args, {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const stderr = typeof error.stderr === "string" ? error.stderr.trim() : "";
    throw new Error(`skills install failed${stderr ? `:\n${stderr}` : ""}`, { cause: error });
  }
  for (const skill of managedSkills) {
    if (!existsSync(join(directory, ".agents", "skills", skill, "SKILL.md"))) {
      throw new Error(`skills install did not produce ${skill}/SKILL.md`);
    }
  }
}

async function stagePack() {
  const staging = await mkdtemp(join(tmpdir(), "meltiply-skills-"));
  try {
    installPack(staging);
    const skills = join(staging, ".agents", "skills");
    await applyContextNames(skills);
    return { staging, skills };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function installStaged(stagedSkills) {
  for (const skill of managedSkills) {
    const target = join(skillsRoot, skill);
    await rm(target, { recursive: true, force: true });
    await cp(join(stagedSkills, skill), target, { recursive: true });
  }
}

async function listRelativeFiles(directory) {
  const files = [];
  for await (const file of walkFiles(directory)) {
    files.push(relative(directory, file).split(sep).join("/"));
  }
  return files.sort();
}

async function compareDirectories(expected, actual) {
  if (!existsSync(actual)) {
    return [`missing directory: ${relative(repositoryRoot, actual)}`];
  }
  const expectedFiles = await listRelativeFiles(expected);
  const actualFiles = await listRelativeFiles(actual);
  const failures = [];
  for (const file of expectedFiles) {
    if (!actualFiles.includes(file)) {
      failures.push(`missing file: ${relative(repositoryRoot, join(actual, file))}`);
      continue;
    }
    const [expectedContent, actualContent] = await Promise.all([
      readFile(join(expected, file)),
      readFile(join(actual, file)),
    ]);
    if (!expectedContent.equals(actualContent)) {
      failures.push(`outdated file: ${relative(repositoryRoot, join(actual, file))}`);
    }
  }
  for (const file of actualFiles) {
    if (!expectedFiles.includes(file)) {
      failures.push(`unexpected file: ${relative(repositoryRoot, join(actual, file))}`);
    }
  }
  return failures;
}

async function check() {
  const staged = await stagePack();
  try {
    const failures = [];
    for (const skill of managedSkills) {
      failures.push(
        ...(await compareDirectories(join(staged.skills, skill), join(skillsRoot, skill))),
      );
    }
    if (failures.length > 0) {
      throw new Error(
        `Skills drift from ${pack}@${packRef}:\n${failures.join("\n")}\nRun \`bun run skills:sync\`.`,
      );
    }
    process.stdout.write(
      `Skills match ${pack}@${packRef.slice(0, 7)} (${managedSkills.length} skills).\n`,
    );
  } finally {
    await rm(staged.staging, { recursive: true, force: true });
  }
}

async function sync() {
  const staged = await stagePack();
  try {
    await installStaged(staged.skills);
    process.stdout.write(
      `Synced ${managedSkills.length} skills from ${pack}@${packRef.slice(0, 7)}.\n`,
    );
  } finally {
    await rm(staged.staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.includes("--check")) {
      await check();
    } else {
      await sync();
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
