#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand as defaultRunCommand } from "./command-runner.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const actions = ["create", "update", "adopted", "replace", "delete", "orphaned"];
const unsafeActions = ["replace", "delete", "orphaned"];
const ansiPattern = /\x1B\[[0-9;]*m/g;

export function summarizeAdoptionPlan(planOutput) {
  if (!planOutput || planOutput.trim() === "") {
    throw new TypeError("adoption plan output is empty");
  }
  const line = planOutput
    .replace(ansiPattern, "")
    .split("\n")
    .find((entry) => entry.trim().startsWith("Plan:"));
  if (line === undefined) {
    throw new TypeError("adoption plan output has no Plan summary line");
  }
  const counts = Object.fromEntries(actions.map((action) => [action, 0]));
  for (const [, count, action] of line.matchAll(/(\d+) to (\w+)/g)) {
    if (!(action in counts)) {
      throw new TypeError(`adoption plan summary has unknown action: ${action}`);
    }
    counts[action] = Number(count);
  }
  return counts;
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
  try {
    const { counts } = await runAdoptionPlan({ stage });
    console.log(JSON.stringify({ counts, stage, status: "zero-replacement" }));
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : "adoption plan failed");
    process.exitCode = 1;
  }
}
