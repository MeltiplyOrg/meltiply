import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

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
import {
  assertRequiredReviewerProtection,
  verifyGithubEnvironmentProtection,
} from "./github-environment.mjs";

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

function githubFetch({ approvals, branchPolicies = masterBranchPolicies, environment }) {
  return async (url) => {
    const path = url.pathname;
    if (
      path.endsWith(
        `/environments/${approvals === undefined ? "missing" : (environment?.name ?? "staging")}`,
      )
    ) {
      return new Response(JSON.stringify(environment ?? {}), { status: 200 });
    }
    if (path.endsWith("/deployment-branch-policies")) {
      return new Response(JSON.stringify(branchPolicies), { status: 200 });
    }
    if (path.includes("/approvals")) {
      return new Response(JSON.stringify(approvals ?? []), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
}

const masterBranchPolicies = {
  total_count: 1,
  branch_policies: [{ name: "master", type: "branch" }],
};

const protectedEnvironment = {
  name: "staging",
  deployment_branch_policy: {
    protected_branches: false,
    custom_branch_policies: true,
  },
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
    assert.equal(approval.protection.deployment_branch_restriction, "master");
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

test("GitHub environment protection requires self-review prevention and branch restriction", () => {
  assert.deepEqual(
    assertRequiredReviewerProtection(protectedEnvironment, "staging", masterBranchPolicies),
    {
      deployment_branch_restriction: "master",
      prevent_self_review: true,
      reviewer_count: 1,
      required_reviewers: true,
    },
  );

  const protectedBranchesOnly = {
    ...protectedEnvironment,
    deployment_branch_policy: { protected_branches: true, custom_branch_policies: false },
  };

  for (const [payload, branchPolicies, pattern] of [
    [
      {
        ...protectedEnvironment,
        protection_rules: [
          { type: "required_reviewers", prevent_self_review: false, reviewers: [{ type: "User" }] },
        ],
      },
      undefined,
      /self-review/,
    ],
    [protectedBranchesOnly, undefined, /protected-branches mode is not sufficient/],
    [
      { ...protectedEnvironment, deployment_branch_policy: null },
      undefined,
      /deployment branch restriction/,
    ],
    [protectedEnvironment, undefined, /custom deployment branches/],
    [
      protectedEnvironment,
      { total_count: 1, branch_policies: [{ name: "*", type: "branch" }] },
      /custom deployment branches/,
    ],
    [
      protectedEnvironment,
      { total_count: 1, branch_policies: [{ name: "master" }] },
      /expected one of/,
    ],
    [
      protectedEnvironment,
      {
        total_count: 2,
        branch_policies: [
          { name: "master", type: "branch" },
          { name: "feature", type: "branch" },
        ],
      },
      /custom deployment branches/,
    ],
  ]) {
    assert.throws(
      () => assertRequiredReviewerProtection(payload, "staging", branchPolicies),
      pattern,
    );
  }
});

test("GitHub environment protection fetches and verifies the custom master branch policy", async () => {
  const calls = [];
  const protection = await verifyGithubEnvironmentProtection({
    environmentName: "staging",
    fetchImpl: async (url) => {
      const target = new URL(url);
      calls.push(target.pathname);
      if (target.pathname.endsWith("/deployment-branch-policies")) {
        return Response.json(masterBranchPolicies);
      }
      return Response.json(protectedEnvironment);
    },
    repository: "MeltiplyOrg/meltiply",
    token: "workflow-token",
  });
  assert.equal(protection.deployment_branch_restriction, "master");
  assert.deepEqual(calls, [
    "/repos/MeltiplyOrg/meltiply/environments/staging",
    "/repos/MeltiplyOrg/meltiply/environments/staging/deployment-branch-policies",
  ]);
});

test("GitHub environment protection fails closed on non-404 API errors", async () => {
  await assert.rejects(
    verifyGithubEnvironmentProtection({
      environmentName: "staging",
      fetchImpl: async () => new Response("rate limited", { status: 500 }),
      repository: "MeltiplyOrg/meltiply",
      token: "workflow-token",
    }),
    /status 500/,
  );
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

test("pull request teardown skips only missing protection and fails on API errors", async () => {
  const workflow = await readFile(
    new URL("../../.github/workflows/alchemy-pr-stages.yml", import.meta.url),
    "utf8",
  );
  const runMarker = "        run: |";
  const start = workflow.indexOf(runMarker);
  const end = workflow.indexOf("\n\n  stage:", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const embedded = workflow
    .slice(start + runMarker.length, end)
    .split("\n")
    .map((line) => line.replace(/^          /, ""))
    .join("\n");
  assert.match(embedded, /protection_active\(\)/);

  const directory = await mkdtemp(path.join(tmpdir(), "alchemy-preflight-"));
  try {
    const script = path.join(directory, "preflight.sh");
    const bin = path.join(directory, "bin");
    const fakeGh = path.join(bin, "gh");
    await mkdir(bin, { recursive: true });
    await writeFile(script, embedded, { mode: 0o700 });
    await writeFile(
      fakeGh,
      `#!/usr/bin/env bash
set -euo pipefail
args="$*"
if [[ "$args" == *"/pulls/229"* ]]; then
  printf '%s\\n' 'MeltiplyOrg/meltiply'
  exit 0
fi
if [[ "$args" == *"/environments/pull-request/deployment-branch-policies"* ]]; then
  printf '%s\\n' '{"total_count":1,"branch_policies":[{"name":"master","type":"branch"}]}'
  exit 0
fi
if [[ "$args" == *"/environments/pull-request"* ]]; then
  case "$MODE" in
    missing)
      echo 'gh: Not Found (HTTP 404)' >&2
      exit 1
      ;;
    error)
      echo 'gh: server failure (HTTP 500)' >&2
      exit 1
      ;;
    unprotected)
      printf '%s\\n' '{"name":"pull-request","protection_rules":[],"deployment_branch_policy":null}'
      ;;
    missingprevent)
      printf '%s\\n' '{"name":"pull-request","deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true},"protection_rules":[{"type":"required_reviewers","prevent_self_review":false,"reviewers":[{"type":"User"}]}]}'
      ;;
    emptyreviewer)
      printf '%s\\n' '{"name":"pull-request","deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true},"protection_rules":[{"type":"required_reviewers","prevent_self_review":true,"reviewers":[]}]}'
      ;;
    validcustom)
      printf '%s\\n' '{"name":"pull-request","deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true},"protection_rules":[{"type":"required_reviewers","prevent_self_review":true,"reviewers":[{"type":"User"}]}]}'
      ;;
    protectedonly)
      printf '%s\\n' '{"name":"pull-request","deployment_branch_policy":{"protected_branches":true,"custom_branch_policies":false},"protection_rules":[{"type":"required_reviewers","prevent_self_review":true,"reviewers":[{"type":"User"}]}]}'
      ;;
    *)
      echo "unexpected mode $MODE" >&2
      exit 98
      ;;
  esac
  exit 0
fi
echo "unexpected gh invocation: $args" >&2
exit 99
`,
      { mode: 0o700 },
    );
    await chmod(script, 0o700);
    await chmod(fakeGh, 0o700);

    const run = async (mode) => {
      const output = path.join(directory, `output-${mode}`);
      const result = spawnSync("bash", [script], {
        encoding: "utf8",
        env: {
          ...process.env,
          EVENT_ACTION: "closed",
          EVENT_LABEL: "",
          EVENT_NAME: "pull_request_target",
          EVENT_NUMBER: "229",
          GITHUB_OUTPUT: output,
          GITHUB_REF_NAME: "master",
          GITHUB_REPOSITORY: "MeltiplyOrg/meltiply",
          GITHUB_TOKEN: "workflow-token",
          INPUT_ACTION: "",
          INPUT_HEAD_SHA: "",
          INPUT_NUMBER: "",
          MODE: mode,
          PATH: `${bin}:${process.env.PATH}`,
        },
      });
      const text = await readFile(output, "utf8").catch(() => "");
      return { output: text, result };
    };

    for (const mode of ["missing", "unprotected"]) {
      const { output, result } = await run(mode);
      assert.equal(result.status, 0, result.stderr);
      assert.match(output, /enabled=0/);
    }
    const valid = await run("validcustom");
    assert.equal(valid.result.status, 0, valid.result.stderr);
    assert.match(valid.output, /enabled=1/);
    const protectedOnly = await run("protectedonly");
    assert.notEqual(protectedOnly.result.status, 0);
    assert.match(protectedOnly.result.stderr, /protected-branches mode is not sufficient/);
    const failure = await run("error");
    assert.notEqual(failure.result.status, 0);
    assert.match(failure.result.stderr, /environment protection lookup failed/);
    assert.doesNotMatch(failure.output, /enabled=0/);
    const selfReview = await run("missingprevent");
    assert.notEqual(selfReview.result.status, 0);
    assert.match(selfReview.result.stderr, /self-review/);
    const emptyReviewer = await run("emptyreviewer");
    assert.notEqual(emptyReviewer.result.status, 0);
    assert.match(emptyReviewer.result.stderr, /required-reviewer rule is empty/);
  } finally {
    await rm(directory, { recursive: true, force: true });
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
  assert.match(workflow, /cache-mode: none/);
  assert.match(workflow, /prevent_self_review/);
  assert.match(workflow, /deployment-branch-policies/);
  assert.match(workflow, /format\('-ignored-\{0\}', github\.run_id\)/);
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
