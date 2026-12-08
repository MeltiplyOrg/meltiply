import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";

import {
  buildAlchemyReleaseInput,
  buildAlchemyReleaseSteps,
  deploymentEnvironment,
  pullRequestStageCommands,
  revalidateAlchemyPlan,
  rolloutPercentages,
  smokeAlchemyRelease,
  validateAlchemyReleaseSpec,
  validatePullRequestStage,
  writeApprovalEvidence,
} from "./alchemy-release.mjs";

const sha = "a".repeat(40);
const digest = "b".repeat(64);

function spec(overrides = {}) {
  return validateAlchemyReleaseSpec({
    app_url: "https://staging.meltiply.com",
    deployment_mode: "update",
    environment: "staging",
    git_sha: sha,
    neon_branch_id: "br-test",
    neon_project_id: "project-test",
    release_id: `staging-${sha.slice(0, 12)}`,
    restore_point_expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
    schema_version: 2,
    ...overrides,
  });
}

test("Alchemy release input is canonical, slim, and rejects legacy or malformed values", () => {
  const input = spec();
  assert.equal(input.schema_version, 2);
  assert.equal(input.app_url, "https://staging.meltiply.com");
  assert.throws(() => spec({ environment: "preview" }), /environment/);
  assert.throws(() => spec({ git_sha: "bad" }), /git_sha/);
  assert.throws(() => spec({ runtime: {} }), /Unrecognized key/);
  assert.throws(() => spec({ app_url: "https://user:pw@staging.meltiply.com" }), /app_url/);
});

test("input builder derives release id and restore expiry", () => {
  const input = buildAlchemyReleaseInput({
    appUrl: "https://app.meltiply.com",
    deploymentMode: "update",
    environment: "production",
    gitSha: sha,
    neonBranchId: "br-prod",
    neonProjectId: "prod-project",
    now: () => Date.parse("2026-01-01T00:00:00.000Z"),
  });
  assert.equal(input.release_id, `production-${sha.slice(0, 12)}`);
  assert.equal(input.restore_point_expires_at, "2026-01-15T00:00:00.000Z");
});

test("release steps are migration, Alchemy deployment, then smoke for every rollout step", () => {
  for (const percentage of rolloutPercentages) {
    const steps = buildAlchemyReleaseSteps({ environment: "production", gitSha: sha, percentage });
    assert.deepEqual(
      steps.map((step) => step.name),
      [
        "migrate-expand",
        `alchemy-deploy-${percentage === 100 ? "full" : `p${percentage}`}`,
        `smoke-${percentage === 100 ? "full" : `p${percentage}`}`,
      ],
    );
  }
  assert.throws(
    () => buildAlchemyReleaseSteps({ environment: "staging", gitSha: sha, percentage: 10 }),
    /percentage/,
  );
});

test("deployment environment wires gradual rollout, domain attachment, consumers, and queue pause state", () => {
  assert.deepEqual(deploymentEnvironment({ percentage: 25, spec: spec() }), {
    MELTIPLY_API_ROLLOUT_PERCENTAGE: "25",
    MELTIPLY_APP_URL: "https://staging.meltiply.com",
    MELTIPLY_ATTACH_CUSTOM_DOMAINS: "true",
    MELTIPLY_ATTACH_QUEUE_CONSUMERS: "true",
    MELTIPLY_QUEUE_DELIVERY_PAUSED: "true",
    MELTIPLY_VERSION: sha,
  });
  assert.equal(
    deploymentEnvironment({ percentage: 100, spec: spec() }).MELTIPLY_QUEUE_DELIVERY_PAUSED,
    "false",
  );
});

function githubFetch({ approvals, environment }) {
  return async (url) => {
    const path = url.pathname;
    if (
      path.endsWith(
        `/environments/${approvals === undefined ? "missing" : (environment?.name ?? "staging")}`,
      )
    ) {
      return new Response(JSON.stringify(environment ?? {}), { status: 200 });
    }
    if (path.includes("/approvals")) {
      return new Response(JSON.stringify(approvals ?? []), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

const protectedEnvironment = {
  name: "staging",
  protection_rules: [
    {
      type: "required_reviewers",
      prevent_self_review: true,
      reviewers: [{ type: "User" }],
    },
  ],
};

const approvedReviews = [
  {
    state: "approved",
    user: { login: "actual-reviewer" },
    environments: [{ name: "staging" }],
  },
];

function githubActionsEnvironment() {
  return {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: "MeltiplyOrg/meltiply",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "12345",
    GITHUB_TOKEN: "workflow-token",
  };
}

test("GitHub approval evidence records real protection and approver metadata", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-approval-"));
  try {
    const approval = await writeApprovalEvidence({
      environment: githubActionsEnvironment(),
      fetchImpl: githubFetch({ approvals: approvedReviews, environment: protectedEnvironment }),
      outDir,
      planDigest: digest,
      spec: spec(),
    });
    assert.equal(approval.kind, "github-environment-protection");
    assert.deepEqual(approval.actors, ["actual-reviewer"]);
    assert.equal(approval.protection.required_reviewers, true);
    assert.equal(approval.protection.prevent_self_review, true);
    assert.equal("actor" in approval, false);
    const persisted = JSON.parse(
      await readFile(path.join(outDir, "alchemy-approval.json"), "utf8"),
    );
    assert.deepEqual(persisted.actors, ["actual-reviewer"]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("GitHub approval evidence fails closed without protection, approval, or the right environment", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-approval-"));
  try {
    const base = {
      environment: githubActionsEnvironment(),
      outDir,
      planDigest: digest,
      spec: spec(),
    };
    await assert.rejects(
      writeApprovalEvidence({
        ...base,
        fetchImpl: githubFetch({
          approvals: approvedReviews,
          environment: { name: "staging", protection_rules: [] },
        }),
      }),
      /required-reviewer/,
    );
    await assert.rejects(
      writeApprovalEvidence({
        ...base,
        fetchImpl: githubFetch({ approvals: [], environment: protectedEnvironment }),
      }),
      /no approved GitHub deployment review/,
    );
    await assert.rejects(
      writeApprovalEvidence({
        ...base,
        fetchImpl: githubFetch({
          approvals: [
            {
              state: "approved",
              user: { login: "wrong-environment-reviewer" },
              environments: [{ name: "production" }],
            },
          ],
          environment: protectedEnvironment,
        }),
      }),
      /no approved GitHub deployment review/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("smoke accepts the health contract and requires the release commit at 100 percent", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-smoke-"));
  try {
    const health = {
      contract_version: "v1",
      environment: "staging",
      status: "ok",
      version: sha,
    };
    const response = new Response(JSON.stringify(health), { status: 200 });
    const evidence = await smokeAlchemyRelease({
      fetchImpl: async () => response.clone(),
      outDir,
      percentage: 100,
      spec: spec(),
    });
    assert.equal(evidence.status, "passed");
    assert.equal(evidence.health.version, sha);
    const oldVersion = { ...health, version: "c".repeat(40) };
    await assert.rejects(
      smokeAlchemyRelease({
        fetchImpl: async () => new Response(JSON.stringify(oldVersion), { status: 200 }),
        outDir,
        pause: async () => {},
        percentage: 100,
        spec: spec(),
      }),
      /100% rollout/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("fresh plan revalidation accepts the reviewed digest and rejects drift", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-plan-revalidation-"));
  const runCommand = async (command, args) => {
    if (command === "git" && args[0] === "rev-parse") return { stdout: `${sha}\n`, stderr: "" };
    if (command === "git" && args[0] === "status") return { stdout: "", stderr: "" };
    if (command === "bun") return { stdout: "reviewed plan\n", stderr: "" };
    throw new Error(`unexpected command ${command}`);
  };
  try {
    const matchingDigest = createHash("sha256").update("reviewed plan\n").digest("hex");
    const evidence = await revalidateAlchemyPlan({
      outDir,
      planDigest: matchingDigest,
      repoRoot: process.cwd(),
      runCommand,
      spec: spec(),
    });
    assert.equal(evidence.status, "matched");
    assert.equal(evidence.fresh_plan_digest, matchingDigest);
    await assert.rejects(
      revalidateAlchemyPlan({
        outDir,
        planDigest: digest,
        repoRoot: process.cwd(),
        runCommand,
        spec: spec(),
      }),
      /does not match the reviewed plan digest/,
    );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("pull request stage control uses trusted default-branch triggers only", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/alchemy-pr-stages.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /pull_request_target:/);
  assert.doesNotMatch(workflow, /^ {2}pull_request:\s*$/m);
  assert.match(workflow, /types: \[unlabeled, closed\]/);
  assert.match(workflow, /head_sha:/);
  assert.match(workflow, /ref: \$\{\{ inputs\.head_sha \}\}/);
  assert.match(workflow, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(workflow, /ref: \$\{\{ github\.event\.pull_request\./);
  assert.match(workflow, /required-reviewer protection/);
});

test("pull request stages are canonical positive pr stages", () => {
  assert.equal(validatePullRequestStage("pr-229"), "pr-229");
  assert.deepEqual(pullRequestStageCommands(229), {
    stage: "pr-229",
    deploy: ["bun", "x", "alchemy", "deploy", "--stage", "pr-229", "--yes"],
    destroy: ["bun", "x", "alchemy", "destroy", "--stage", "pr-229", "--yes"],
  });
  for (const invalid of ["pr-0", "pr-01", "preview", "pr-9007199254740993"]) {
    assert.throws(() => validatePullRequestStage(invalid), /pr-<positive integer>/);
  }
});
