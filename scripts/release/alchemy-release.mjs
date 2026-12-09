import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { assertDatabaseRoles } from "../lib/database-roles.mjs";
import { runCommand as defaultRunCommand } from "./command-runner.mjs";
import { sha256, verifyReleaseCheckout, writeEvidence, readJsonFile } from "./release-guard.mjs";
import { loadMigrations, migrateDatabase } from "./release-migrate.mjs";
import { createRestorePoint } from "./release-restore.mjs";
import {
  fetchGithubEnvironmentApproval,
  verifyGithubEnvironmentProtection,
} from "./github-environment.mjs";
import { assertZeroReplacementAdoptionPlan } from "./adoption-plan.mjs";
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

export function adoptFlag(spec) {
  return spec?.adopt_existing === true ? ["--adopt"] : [];
}

async function executeAlchemyPlan({ environment, repoRoot, runCommand, spec }) {
  const result = await runCommand(
    "bun",
    [
      "x",
      "alchemy",
      "plan",
      "--stage",
      spec.environment,
      "--detailed",
      "--no-input",
      ...adoptFlag(spec),
    ],
    { cwd: repoRoot, env: { ...environment, CI: "true" } },
  );
  const planOutput = `${result.stdout}${result.stderr}`;
  if (planOutput.trim() === "") throw new Error("alchemy plan produced no reviewable output");
  // `alchemy plan` exits 0 even when it would replace or delete adopted
  // resources, and the digest only proves the plan did not change. When
  // adopting, the zero-replacement gate must therefore run here so the
  // plan job, revalidation, and (through revalidation) deploy all fail
  // closed on an unsafe plan before anything is applied.
  if (adoptFlag(spec).length > 0) assertZeroReplacementAdoptionPlan(planOutput);
  return { digest: sha256(planOutput), planOutput };
}

export async function runAlchemyPlan({
  environment = process.env,
  outDir,
  repoRoot,
  runCommand = defaultRunCommand,
  spec,
}) {
  await verifyReleaseCheckout({ repoRoot, runCommand, spec });
  const { digest, planOutput } = await executeAlchemyPlan({
    environment,
    repoRoot,
    runCommand,
    spec,
  });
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

async function approvalRecord({ environment, fetchImpl, planDigest, spec }) {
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
      "GITHUB_TOKEN",
    ]) {
      if (!environment[name]?.trim())
        throw new TypeError(`${name} is required for GitHub approval evidence`);
    }
    const protection = await verifyGithubEnvironmentProtection({
      environmentName: spec.environment,
      fetchImpl,
      repository: environment.GITHUB_REPOSITORY,
      token: environment.GITHUB_TOKEN,
    });
    const approval = await fetchGithubEnvironmentApproval({
      environmentName: spec.environment,
      fetchImpl,
      repository: environment.GITHUB_REPOSITORY,
      runId: environment.GITHUB_RUN_ID,
      token: environment.GITHUB_TOKEN,
    });
    return {
      ...base,
      actors: approval.actors,
      kind: "github-environment-protection",
      protection,
      repository: environment.GITHUB_REPOSITORY,
      workflow_run_attempt: environment.GITHUB_RUN_ATTEMPT,
      workflow_run_id: environment.GITHUB_RUN_ID,
    };
  }
  throw new TypeError("GitHub protected-environment approval proof is required");
}

export async function writeApprovalEvidence({
  environment = process.env,
  fetchImpl,
  outDir,
  planDigest,
  spec,
}) {
  if (!digestPattern.test(planDigest))
    throw new TypeError("plan digest must be a SHA-256 hex digest");
  const approval = await approvalRecord({ environment, fetchImpl, planDigest, spec });
  await writeEvidence(outDir, "alchemy-approval.json", approval);
  return approval;
}

const approvalEvidenceSchema = z
  .object({
    actors: z.array(z.string().min(1)).min(1),
    environment: z.enum(["staging", "production"]),
    kind: z.literal("github-environment-protection"),
    pipeline_sha: z.string().regex(/^[0-9a-f]{40}$/),
    plan_digest: z.string().regex(digestPattern),
    protection: z
      .object({
        deployment_branch_restriction: z.literal("master"),
        prevent_self_review: z.literal(true),
        required_reviewers: z.literal(true),
        reviewer_count: z.number().int().min(1),
      })
      .strict(),
    release_id: z.string().min(1),
    repository: z.string().min(1),
    schema_version: z.literal(2),
    status: z.literal("approved"),
    workflow_run_attempt: z.string().min(1),
    workflow_run_id: z.string().min(1),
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

export async function revalidateAlchemyPlan({
  environment = process.env,
  outDir,
  planDigest,
  repoRoot,
  runCommand = defaultRunCommand,
  spec,
}) {
  if (!digestPattern.test(planDigest))
    throw new TypeError("reviewed plan digest must be a SHA-256 hex digest");
  await verifyReleaseCheckout({ repoRoot, runCommand, spec });
  const { digest, planOutput } = await executeAlchemyPlan({
    environment,
    repoRoot,
    runCommand,
    spec,
  });
  if (digest !== planDigest) {
    throw new TypeError("fresh Alchemy plan digest does not match the reviewed plan digest");
  }
  const evidence = {
    environment: spec.environment,
    fresh_plan_digest: digest,
    git_sha: spec.git_sha,
    release_id: spec.release_id,
    reviewed_plan_digest: planDigest,
    schema_version: 2,
    status: "matched",
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "alchemy-plan-revalidation.txt"), planOutput, { mode: 0o600 });
  await writeEvidence(outDir, "alchemy-plan-revalidation.json", evidence);
  return evidence;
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
    [
      "x",
      "alchemy",
      "deploy",
      "--stage",
      spec.environment,
      "--yes",
      "--no-input",
      ...adoptFlag(spec),
    ],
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
