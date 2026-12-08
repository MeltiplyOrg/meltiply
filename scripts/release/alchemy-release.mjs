#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const rolloutPercentages = Object.freeze([5, 25, 50, 100]);
const environments = new Set(["staging", "production"]);
const shaPattern = /^[0-9a-f]{40}$/;
const pullRequestStagePattern = /^pr-([1-9][0-9]*)$/;

export function validateAlchemyReleaseInput({ environment, gitSha, percentage }) {
  if (!environments.has(environment)) {
    throw new TypeError("environment must be staging or production");
  }
  if (!shaPattern.test(gitSha))
    throw new TypeError("gitSha must be a 40-character lowercase hex sha");
  if (!rolloutPercentages.includes(percentage)) {
    throw new TypeError(`rollout percentage must be one of ${rolloutPercentages.join(", ")}`);
  }
  return Object.freeze({ environment, gitSha, percentage });
}

export function buildAlchemyReleaseSteps(input) {
  const release = validateAlchemyReleaseInput(input);
  const suffix = release.percentage === 100 ? "full" : `p${release.percentage}`;
  return Object.freeze([
    Object.freeze({
      name: "migrate-expand",
      command: ["bun", "run", "release:migrate", "--phase", "expand"],
      required: true,
    }),
    Object.freeze({
      name: `alchemy-deploy-${suffix}`,
      command: ["bun", "x", "alchemy", "deploy", "--stage", release.environment, "--yes"],
      env: { MELTIPLY_API_ROLLOUT_PERCENTAGE: String(release.percentage) },
      required: true,
    }),
    Object.freeze({
      name: `smoke-${suffix}`,
      command: [
        "bun",
        "run",
        "release:smoke",
        "--phase",
        "live",
        "--percentage",
        String(release.percentage),
      ],
      required: true,
    }),
  ]);
}

export function validatePullRequestStage(value) {
  const match = pullRequestStagePattern.exec(value);
  if (!match || Number(match[1]) > Number.MAX_SAFE_INTEGER) {
    throw new TypeError("pull request stage must be pr-<positive integer>");
  }
  return value;
}

export function pullRequestStageCommands(number) {
  if (!/^[1-9][0-9]*$/.test(String(number)))
    throw new TypeError("pull request number must be positive");
  const stage = validatePullRequestStage(`pr-${number}`);
  return Object.freeze({
    deploy: ["bun", "x", "alchemy", "deploy", "--stage", stage, "--yes"],
    destroy: ["bun", "x", "alchemy", "destroy", "--stage", stage, "--yes"],
    stage,
  });
}

function main(argv) {
  const [mode, environment, gitSha, percentage] = argv;
  if (mode === "plan") {
    const steps = buildAlchemyReleaseSteps({ environment, gitSha, percentage: Number(percentage) });
    console.log(JSON.stringify({ steps }, null, 2));
    return;
  }
  if (mode === "pr-stage") {
    console.log(JSON.stringify(pullRequestStageCommands(environment), null, 2));
    return;
  }
  throw new TypeError(
    "usage: alchemy-release.mjs plan <environment> <sha> <percentage> | pr-stage <number>",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
