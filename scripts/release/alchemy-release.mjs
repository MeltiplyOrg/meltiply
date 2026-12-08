import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { assertDatabaseRoles } from "../lib/database-roles.mjs";
import { runCommand as defaultRunCommand } from "./command-runner.mjs";
import { sha256, verifyReleaseCheckout, writeEvidence, readJsonFile } from "./release-guard.mjs";
import { loadMigrations, migrateDatabase } from "./release-migrate.mjs";
import { createRestorePoint } from "./release-restore.mjs";
import { validateAlchemyReleaseInput } from "./alchemy-release-input.mjs";

export {
  buildAlchemyReleaseInput,
  buildAlchemyReleaseSteps,
  loadAlchemyReleaseSpec,
  rolloutPercentages,
  validateAlchemyReleaseSpec,
} from "./alchemy-release-input.mjs";
export { smokeAlchemyRelease } from "./alchemy-release-smoke.mjs";

const digestPattern = /^[0-9a-f]{64}$/;
const pullRequestStagePattern = /^pr-([1-9][0-9]*)$/;
import { validateDatabaseEnvironment } from "./release-lib.mjs";

export async function runAlchemyPlan({
  environment = process.env,
  outDir,
  repoRoot,
  runCommand = defaultRunCommand,
  spec,
}) {
  await verifyReleaseCheckout({ repoRoot, runCommand, spec });
  const result = await runCommand(
    "bun",
    ["x", "alchemy", "plan", "--stage", spec.environment, "--detailed", "--no-input"],
    { cwd: repoRoot, env: { ...environment, CI: "true" } },
  );
  const planOutput = `${result.stdout}${result.stderr}`;
  if (planOutput.trim() === "") throw new Error("alchemy plan produced no reviewable output");
  const digest = sha256(planOutput);
  const evidence = {
    environment: spec.environment,
    git_sha: spec.git_sha,
    plan_digest: digest,
    release_id: spec.release_id,
    schema_version: 2,
    status: "planned",
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "alchemy-plan.txt"), planOutput, { mode: 0o600 });
  await writeEvidence(outDir, "alchemy-plan-evidence.json", evidence);
  return evidence;
}

function approvalRecord({ environment, planDigest, spec }) {
  const base = {
    environment: spec.environment,
    pipeline_sha: spec.git_sha,
    plan_digest: planDigest,
    release_id: spec.release_id,
    schema_version: 2,
    status: "approved",
  };
  if (environment.GITHUB_ACTIONS === "true") {
    for (const name of [
      "GITHUB_REPOSITORY",
      "GITHUB_RUN_ID",
      "GITHUB_RUN_ATTEMPT",
      "GITHUB_ACTOR",
    ]) {
      if (!environment[name]?.trim())
        throw new TypeError(`${name} is required for GitHub approval evidence`);
    }
    return {
      ...base,
      actor: environment.GITHUB_ACTOR,
      kind: "github-environment-protection",
      repository: environment.GITHUB_REPOSITORY,
      workflow_run_attempt: environment.GITHUB_RUN_ATTEMPT,
      workflow_run_id: environment.GITHUB_RUN_ID,
    };
  }
  const operator = environment.MELTIPLY_RELEASE_OPERATOR?.trim();
  if (!operator) {
    throw new TypeError("MELTIPLY_RELEASE_OPERATOR is required outside GitHub Actions");
  }
  return { ...base, actor: operator, kind: "operator-approval" };
}

export async function writeApprovalEvidence({
  environment = process.env,
  outDir,
  planDigest,
  spec,
}) {
  if (!digestPattern.test(planDigest))
    throw new TypeError("plan digest must be a SHA-256 hex digest");
  const approval = approvalRecord({ environment, planDigest, spec });
  await writeEvidence(outDir, "alchemy-approval.json", approval);
  return approval;
}

const approvalEvidenceSchema = z
  .object({
    actor: z.string().min(1),
    environment: z.enum(["staging", "production"]),
    kind: z.enum(["github-environment-protection", "operator-approval"]),
    pipeline_sha: z.string().regex(/^[0-9a-f]{40}$/),
    plan_digest: z.string().regex(digestPattern),
    release_id: z.string().min(1),
    repository: z.string().optional(),
    schema_version: z.literal(2),
    status: z.literal("approved"),
    workflow_run_attempt: z.string().optional(),
    workflow_run_id: z.string().optional(),
  })
  .strict();

async function requireApprovalEvidence({ outDir, planDigest, spec }) {
  const approval = await readJsonFile(
    path.join(outDir, "alchemy-approval.json"),
    "Alchemy approval evidence",
  );
  const parsed = approvalEvidenceSchema.safeParse(approval);
  if (
    !parsed.success ||
    parsed.data.environment !== spec.environment ||
    parsed.data.release_id !== spec.release_id ||
    parsed.data.pipeline_sha !== spec.git_sha ||
    parsed.data.plan_digest !== planDigest
  ) {
    throw new TypeError("Alchemy approval evidence does not match the reviewed release plan");
  }
  return parsed.data;
}

export async function migrateAlchemyRelease({
  environment = process.env,
  outDir,
  planDigest,
  repoRoot,
  spec,
}) {
  const approval = await requireApprovalEvidence({ outDir, planDigest, spec });
  const approvals = [approval];
  await createRestorePoint({ approvals, environment, outDir, planDigest, spec });
  return migrateDatabase({
    approvals,
    environment,
    outDir,
    phase: spec.deployment_mode === "bootstrap" ? "bootstrap" : "expand",
    planDigest,
    repoRoot,
    spec,
  });
}

export function deploymentEnvironment({ percentage, spec }) {
  validateAlchemyReleaseInput({ environment: spec.environment, gitSha: spec.git_sha, percentage });
  return {
    MELTIPLY_API_ROLLOUT_PERCENTAGE: String(percentage),
    MELTIPLY_APP_URL: spec.app_url,
    MELTIPLY_ATTACH_CUSTOM_DOMAINS: "true",
    MELTIPLY_ATTACH_QUEUE_CONSUMERS: "true",
    MELTIPLY_QUEUE_DELIVERY_PAUSED: percentage === 100 ? "false" : "true",
    MELTIPLY_VERSION: spec.git_sha,
  };
}

export async function deployAlchemyRelease({
  confirm,
  environment = process.env,
  outDir,
  percentage,
  planDigest,
  repoRoot,
  runCommand = defaultRunCommand,
  spec,
}) {
  await verifyReleaseCheckout({ repoRoot, runCommand, spec });
  const expected = `release ${spec.environment} ${spec.git_sha}`;
  if (confirm !== expected) throw new TypeError(`--confirm must exactly equal ${expected}`);
  const approval = await requireApprovalEvidence({ outDir, planDigest, spec });
  const deployEnv = deploymentEnvironment({ percentage, spec });
  const result = await runCommand(
    "bun",
    ["x", "alchemy", "deploy", "--stage", spec.environment, "--yes", "--no-input"],
    { cwd: repoRoot, env: { ...environment, ...deployEnv, CI: "true" } },
  );
  const evidence = {
    approvals: [approval],
    environment: spec.environment,
    git_sha: spec.git_sha,
    percentage,
    plan_digest: planDigest,
    release_id: spec.release_id,
    rollout: deployEnv,
    schema_version: 2,
    status: "deployed",
  };
  await writeEvidence(outDir, `alchemy-deploy-${percentage}.json`, evidence);
  return { ...evidence, outputDigest: sha256(`${result.stdout}${result.stderr}`) };
}

export async function preflightAlchemyRelease({
  clientFactory,
  environment = process.env,
  offline = false,
  repoRoot,
  runCommand = defaultRunCommand,
  spec,
}) {
  await verifyReleaseCheckout({ repoRoot, runCommand, spec });
  const migrations = await loadMigrations(repoRoot);
  const roles = offline
    ? { reason: "offline", status: "skipped" }
    : await assertDatabaseRoles({ clientFactory, environment });
  if (!offline) {
    validateDatabaseEnvironment(environment);
    if (!environment.CLOUDFLARE_API_TOKEN?.trim())
      throw new TypeError("CLOUDFLARE_API_TOKEN is required");
    if (!environment.NEON_API_KEY?.trim()) throw new TypeError("NEON_API_KEY is required");
  }
  return {
    database_roles: roles,
    deployment_mode: spec.deployment_mode,
    environment: spec.environment,
    git_sha: spec.git_sha,
    migration_count: migrations.length,
    offline,
    release_id: spec.release_id,
    schema_version: 2,
    status: "ready",
  };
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
