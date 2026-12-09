#!/usr/bin/env node
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand as defaultRunCommand } from "./command-runner.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const actions = ["create", "update", "adopted", "replace", "delete", "orphaned"];
const unsafeActions = ["replace", "delete", "orphaned"];
const ansiPattern = /\x1B\[[0-9;?]*[A-Za-z]/g;

export function summarizeAdoptionPlan(planOutput) {
  if (!planOutput || planOutput.trim() === "") {
    throw new TypeError("adoption plan output is empty");
  }
  const lines = planOutput
    .replace(ansiPattern, "")
    .split("\n")
    .filter((entry) => entry.trim().startsWith("Plan:"));
  if (lines.length === 0) {
    throw new TypeError("adoption plan output has no Plan summary line");
  }
  if (lines.length > 1) {
    throw new TypeError(
      `adoption plan output has ${lines.length} Plan summary lines; expected exactly one`,
    );
  }
  const [line] = lines;
  if (/^\s*Plan:\s*no\s+(resources|changes)\b/.test(line)) {
    throw new TypeError(
      "adoption plan summary reports no resources or no changes; an adoption plan must list its actions",
    );
  }
  const counts = Object.fromEntries(actions.map((action) => [action, 0]));
  const seen = new Set();
  for (const [, count, action] of line.matchAll(/(\d+) to (\w+)/g)) {
    if (!(action in counts)) {
      throw new TypeError(`adoption plan summary has unknown action: ${action}`);
    }
    if (seen.has(action)) {
      throw new TypeError(`adoption plan summary repeats action: ${action}`);
    }
    seen.add(action);
    counts[action] = Number(count);
  }
  return counts;
}

export async function saveAdoptionPlanArtifact(planOutput, outPath) {
  const digest = createHash("sha256").update(planOutput).digest("hex");
  await writeFile(outPath, planOutput, { mode: 0o600 });
  return digest;
}

export function assertZeroReplacementAdoptionPlan(planOutput) {
  const counts = summarizeAdoptionPlan(planOutput);
  const unsafe = unsafeActions.flatMap((action) =>
    counts[action] > 0 ? [`${counts[action]} to ${action}`] : [],
  );
  if (unsafe.length > 0) {
    throw new TypeError(
      `adoption plan is unsafe: ${unsafe.join(", ")}; replacements, deletions, and orphaned resources must be zero before apply`,
    );
  }
  return counts;
}

export function adoptionPlanCommand(stage) {
  if (stage !== "staging" && stage !== "production") {
    throw new TypeError("adoption plan stage must be staging or production");
  }
  return ["x", "alchemy", "plan", "--stage", stage, "--detailed", "--no-input", "--adopt"];
}

export async function runAdoptionPlan({
  environment = process.env,
  runCommand = defaultRunCommand,
  stage,
}) {
  const result = await runCommand("bun", adoptionPlanCommand(stage), {
    cwd: repoRoot,
    env: { ...environment, CI: "true" },
  });
  const planOutput = `${result.stdout}${result.stderr}`;
  const counts = assertZeroReplacementAdoptionPlan(planOutput);
  return { counts, planOutput };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const stageIndex = process.argv.indexOf("--stage");
  const stage = stageIndex === -1 ? undefined : process.argv[stageIndex + 1];
  const outIndex = process.argv.indexOf("--out");
  const out = outIndex === -1 ? undefined : process.argv[outIndex + 1];
  try {
    const { counts, planOutput } = await runAdoptionPlan({ stage });
    const summary = { counts, stage, status: "zero-replacement" };
    if (out !== undefined) {
      const planSha256 = await saveAdoptionPlanArtifact(planOutput, out);
      Object.assign(summary, { plan_file: out, plan_sha256: planSha256 });
    }
    console.log(JSON.stringify(summary));
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : "adoption plan failed");
    process.exitCode = 1;
  }
}
