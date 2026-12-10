import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  runAlchemyPlan,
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

test("release input rejects the removed adopt_existing field and plans without --adopt", async () => {
  assert.throws(() => spec({ adopt_existing: true }), /adopt_existing/);
  const built = buildAlchemyReleaseInput({
    appUrl: "https://staging.meltiply.com",
    deploymentMode: "bootstrap",
    environment: "staging",
    gitSha: sha,
    neonBranchId: "br-test",
    neonProjectId: "project-test",
  });
  assert.equal("adopt_existing" in built, false);

  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-fresh-plan-"));
  const seenArgs = [];
  const planOutput = "Plan: 47 to create\n";
  const runCommand = async (command, args) => {
    if (command === "git" && args[0] === "rev-parse") return { stdout: `${sha}\n`, stderr: "" };
    if (command === "git" && args[0] === "status") return { stdout: "", stderr: "" };
    seenArgs.push(args);
    return { stdout: planOutput, stderr: "" };
  };
  try {
    const planDigest = createHash("sha256").update(planOutput).digest("hex");
    const evidence = await revalidateAlchemyPlan({
      outDir,
      planDigest,
      repoRoot: process.cwd(),
      runCommand,
      spec: spec(),
    });
    assert.equal(evidence.status, "matched");
    assert.deepEqual(seenArgs, [
      ["x", "alchemy", "plan", "--stage", "staging", "--detailed", "--no-input"],
    ]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("bootstrap mode fails closed unless the reviewed plan contains only creates", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-bootstrap-plan-"));
  const createsPlan = "Plan: 47 to create\n";
  const mixedPlan = "Plan: 40 to create, 7 to update\n";
  let planOutput = createsPlan;
  const runCommand = async (command, args) => {
    if (command === "git" && args[0] === "rev-parse") return { stdout: `${sha}\n`, stderr: "" };
    if (command === "git" && args[0] === "status") return { stdout: "", stderr: "" };
    assert.deepEqual(args.slice(0, 3), ["x", "alchemy", "plan"]);
    return { stdout: planOutput, stderr: "" };
  };
  const bootstrapSpec = () => spec({ deployment_mode: "bootstrap" });
  try {
    const createsDigest = createHash("sha256").update(createsPlan).digest("hex");
    const matched = await revalidateAlchemyPlan({
      outDir,
      planDigest: createsDigest,
      repoRoot: process.cwd(),
      runCommand,
      spec: bootstrapSpec(),
    });
    assert.equal(matched.status, "matched");

    planOutput = mixedPlan;
    const mixedDigest = createHash("sha256").update(mixedPlan).digest("hex");
    await assert.rejects(
      runAlchemyPlan({ outDir, repoRoot: process.cwd(), runCommand, spec: bootstrapSpec() }),
      /not creates-only: 7 to update/,
    );
    await assert.rejects(
      revalidateAlchemyPlan({
        outDir,
        planDigest: mixedDigest,
        repoRoot: process.cwd(),
        runCommand,
        spec: bootstrapSpec(),
      }),
      /not creates-only: 7 to update/,
    );
    // Ordinary update-mode releases keep the previous behavior: the same
    // mixed plan plans and revalidates by digest alone.
    const planned = await runAlchemyPlan({
      outDir,
      repoRoot: process.cwd(),
      runCommand,
      spec: spec(),
    });
    assert.equal(planned.status, "planned");
    assert.equal(planned.plan_digest, mixedDigest);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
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

test("GitHub environment protection requires reviewers and branch restriction, recording the actual self-review setting", () => {
  assert.deepEqual(
    assertRequiredReviewerProtection(protectedEnvironment, "staging", masterBranchPolicies),
    {
      deployment_branch_restriction: "master",
      prevent_self_review: true,
      reviewer_count: 1,
      required_reviewers: true,
    },
  );

  // A solo maintainer's environment does not prevent self-review. That is
  // accepted, and the recorded value is the environment's actual setting.
  for (const rule of [
    { type: "required_reviewers", prevent_self_review: false, reviewers: [{ type: "User" }] },
    { type: "required_reviewers", reviewers: [{ type: "User" }] },
  ]) {
    assert.deepEqual(
      assertRequiredReviewerProtection(
        { ...protectedEnvironment, protection_rules: [rule] },
        "staging",
        masterBranchPolicies,
      ),
      {
        deployment_branch_restriction: "master",
        prevent_self_review: false,
        reviewer_count: 1,
        required_reviewers: true,
      },
    );
  }

  const protectedBranchesOnly = {
    ...protectedEnvironment,
    deployment_branch_policy: { protected_branches: true, custom_branch_policies: false },
  };

  for (const [payload, branchPolicies, pattern] of [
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

test("smoke retries fetch TypeErrors (fresh DNS/TLS) but fast-fails on environment mismatch", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "alchemy-smoke-retry-"));
  try {
    let fetchCalls = 0;
    const dnsError = new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND staging.meltiply.com"), {
        code: "ENOTFOUND",
      }),
    });
    await assert.rejects(
      smokeAlchemyRelease({
        fetchImpl: async () => {
          fetchCalls += 1;
          throw dnsError;
        },
        outDir,
        pause: async () => {},
        percentage: 100,
        spec: spec(),
      }),
      /fetch failed/,
    );
    assert.equal(fetchCalls, 30);

    let mismatchCalls = 0;
    const wrongEnvironment = {
      contract_version: "v1",
      environment: "production",
      status: "ok",
      version: sha,
    };
    await assert.rejects(
      smokeAlchemyRelease({
        fetchImpl: async () => {
          mismatchCalls += 1;
          return new Response(JSON.stringify(wrongEnvironment), { status: 200 });
        },
        outDir,
        pause: async () => {},
        percentage: 100,
        spec: spec(),
      }),
      /not the expected release environment/,
    );
    assert.equal(mismatchCalls, 1);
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

const stageControlScript = new URL("./pr-stage-control.sh", import.meta.url).pathname;

async function withStageControlHarness(runTests) {
  const directory = await mkdtemp(path.join(tmpdir(), "alchemy-pr-stage-control-"));
  try {
    const bin = path.join(directory, "bin");
    const fakeGh = path.join(bin, "gh");
    await mkdir(bin, { recursive: true });
    await writeFile(
      fakeGh,
      `#!/usr/bin/env bash
set -euo pipefail
args="$*"
if [[ "$args" == *"/pulls/229"* ]]; then
  if [[ "$args" == *"@tsv"* ]]; then
    case "$PR_MODE" in
      fork)
        printf '%s\\t%s\\t%s\\t%s\\n' 'fork/meltiply' '${sha}' 'open' '1'
        ;;
      unlabeled)
        printf '%s\\t%s\\t%s\\t%s\\n' 'MeltiplyOrg/meltiply' '${sha}' 'open' '0'
        ;;
      closed)
        printf '%s\\t%s\\t%s\\t%s\\n' 'MeltiplyOrg/meltiply' '${sha}' 'closed' '1'
        ;;
      mismatch)
        printf '%s\\t%s\\t%s\\t%s\\n' 'MeltiplyOrg/meltiply' '${"b".repeat(40)}' 'open' '1'
        ;;
      valid)
        printf '%s\\t%s\\t%s\\t%s\\n' 'MeltiplyOrg/meltiply' '${sha}' 'open' '1'
        ;;
      *)
        echo "unexpected pull request mode $PR_MODE" >&2
        exit 97
        ;;
    esac
    exit 0
  fi
  if [ "$PR_MODE" = "fork" ]; then
    printf '%s\\n' 'fork/meltiply'
  else
    printf '%s\\n' 'MeltiplyOrg/meltiply'
  fi
  exit 0
fi
if [[ "$args" == *"/environments/pull-request/deployment-branch-policies"* ]]; then
  case "$MODE" in
    brancherror)
      echo 'gh: server failure (HTTP 500)' >&2
      exit 1
      ;;
    branchwrong)
      printf '%s\\n' '{"total_count":1,"branch_policies":[{"name":"feature","type":"branch"}]}'
      ;;
    *)
      printf '%s\\n' '{"total_count":1,"branch_policies":[{"name":"master","type":"branch"}]}'
      ;;
  esac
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
    selfreviewallowed)
      printf '%s\\n' '{"name":"pull-request","deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true},"protection_rules":[{"type":"required_reviewers","prevent_self_review":false,"reviewers":[{"type":"User"}]}]}'
      ;;
    emptyreviewer)
      printf '%s\\n' '{"name":"pull-request","deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true},"protection_rules":[{"type":"required_reviewers","prevent_self_review":true,"reviewers":[]}]}'
      ;;
    validcustom | brancherror | branchwrong)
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
if [[ "$args" == *"repos/MeltiplyOrg/meltiply --jq .default_branch"* ]]; then
  if [ "$MODE" = "wrongdefault" ]; then
    printf '%s\\n' 'other'
  else
    printf '%s\\n' 'master'
  fi
  exit 0
fi
echo "unexpected gh invocation: $args" >&2
exit 99
`,
      { mode: 0o700 },
    );

    let runCount = 0;
    const run = async ({
      eventAction = "",
      eventLabel = "",
      eventName,
      inputAction = "",
      inputHeadSha = "",
      inputNumber = "",
      mode = "validcustom",
      pullRequestMode = "valid",
    }) => {
      runCount += 1;
      const output = path.join(directory, `output-${runCount}`);
      const result = spawnSync("bash", [stageControlScript], {
        encoding: "utf8",
        env: {
          ...process.env,
          EVENT_ACTION: eventAction,
          EVENT_LABEL: eventLabel,
          EVENT_NAME: eventName,
          EVENT_NUMBER: eventName === "pull_request_target" ? "229" : "",
          GITHUB_OUTPUT: output,
          GITHUB_REF_NAME: "master",
          GITHUB_REPOSITORY: "MeltiplyOrg/meltiply",
          GITHUB_TOKEN: "workflow-token",
          INPUT_ACTION: inputAction,
          INPUT_HEAD_SHA: inputHeadSha,
          INPUT_NUMBER: inputNumber,
          MODE: mode,
          PATH: `${bin}:${process.env.PATH}`,
          PR_MODE: pullRequestMode,
        },
      });
      const text = await readFile(output, "utf8").catch(() => "");
      return { output: text, result };
    };
    await runTests({ run });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("pull request stage cleanup control skips only missing protection and fails on API errors", async () => {
  await withStageControlHarness(async ({ run }) => {
    const cleanup = { eventAction: "closed", eventName: "pull_request_target" };
    for (const mode of ["missing", "unprotected"]) {
      const { output, result } = await run({ ...cleanup, mode });
      assert.equal(result.status, 0, result.stderr);
      assert.match(output, /enabled=0/);
    }
    const valid = await run(cleanup);
    assert.equal(valid.result.status, 0, valid.result.stderr);
    assert.match(valid.output, /action=destroy/);
    assert.match(valid.output, /enabled=1/);
    assert.match(valid.output, /stage=pr-229/);
    const protectedOnly = await run({ ...cleanup, mode: "protectedonly" });
    assert.notEqual(protectedOnly.result.status, 0);
    assert.match(protectedOnly.result.stderr, /protected-branches mode is not sufficient/);
    const failure = await run({ ...cleanup, mode: "error" });
    assert.notEqual(failure.result.status, 0);
    assert.match(failure.result.stderr, /environment protection lookup failed/);
    assert.doesNotMatch(failure.output, /enabled=0/);
    const branchFailure = await run({ ...cleanup, mode: "brancherror" });
    assert.notEqual(branchFailure.result.status, 0);
    assert.match(branchFailure.result.stderr, /deployment branch policy lookup failed/);
    assert.doesNotMatch(branchFailure.output, /enabled=0/);
    const wrongBranch = await run({ ...cleanup, mode: "branchwrong" });
    assert.notEqual(wrongBranch.result.status, 0);
    assert.match(wrongBranch.result.stderr, /exactly "master"/);
    // Self-review prevention is not required: a solo maintainer's
    // environment (prevent_self_review: false) is complete protection.
    const selfReview = await run({ ...cleanup, mode: "selfreviewallowed" });
    assert.equal(selfReview.result.status, 0, selfReview.result.stderr);
    assert.match(selfReview.output, /action=destroy/);
    assert.match(selfReview.output, /enabled=1/);
    const emptyReviewer = await run({ ...cleanup, mode: "emptyreviewer" });
    assert.notEqual(emptyReviewer.result.status, 0);
    assert.match(emptyReviewer.result.stderr, /required-reviewer rule is empty/);
    const ignored = await run({
      eventAction: "unlabeled",
      eventLabel: "unrelated",
      eventName: "pull_request_target",
      mode: "error",
    });
    assert.equal(ignored.result.status, 0, ignored.result.stderr);
    assert.match(ignored.output, /enabled=0/);
    const wrongDefault = await run({ ...cleanup, mode: "wrongdefault" });
    assert.notEqual(wrongDefault.result.status, 0);
    assert.match(wrongDefault.result.stderr, /trusted default branch/);
  });
});

test("manual pull request stage control validates reviewed same-repository deploys", async () => {
  await withStageControlHarness(async ({ run }) => {
    const deploy = {
      eventName: "workflow_dispatch",
      inputAction: "deploy",
      inputHeadSha: sha,
      inputNumber: "229",
    };
    const valid = await run(deploy);
    assert.equal(valid.result.status, 0, valid.result.stderr);
    assert.match(valid.output, /action=deploy/);
    assert.match(valid.output, /enabled=1/);
    assert.match(valid.output, /number=229/);
    assert.match(valid.output, /reviewed_sha=a{40}/);
    assert.match(valid.output, /stage=pr-229/);

    for (const [overrides, pattern] of [
      [{ pullRequestMode: "fork" }, /same-repository/],
      [{ pullRequestMode: "unlabeled" }, /alchemy-pr-stage label/],
      [{ pullRequestMode: "closed" }, /open pull request/],
      [{ pullRequestMode: "mismatch" }, /does not match the current pull request head/],
      [{ inputHeadSha: "ABC" }, /40-character lowercase commit SHA/],
      [{ mode: "missing" }, /lacks complete reviewer and branch protection/],
      [{ mode: "wrongdefault" }, /trusted default branch/],
    ]) {
      const failure = await run({ ...deploy, ...overrides });
      assert.notEqual(failure.result.status, 0);
      assert.match(failure.result.stderr, pattern);
    }

    const destroy = await run({
      eventName: "workflow_dispatch",
      inputAction: "destroy",
      inputNumber: "229",
      pullRequestMode: "closed",
    });
    assert.equal(destroy.result.status, 0, destroy.result.stderr);
    assert.match(destroy.output, /action=destroy/);
    assert.match(destroy.output, /enabled=1/);
  });
});

test("pull request stage workflows separate deploy control from trusted cleanup", async () => {
  const [workflow, cleanup, control] = await Promise.all([
    readFile(new URL("../../.github/workflows/alchemy-pr-stages.yml", import.meta.url), "utf8"),
    readFile(
      new URL("../../.github/workflows/alchemy-pr-stage-cleanup.yml", import.meta.url),
      "utf8",
    ),
    readFile(new URL("./pr-stage-control.sh", import.meta.url), "utf8"),
  ]);

  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /pull_request_target:/);
  assert.doesNotMatch(workflow, /^ {2}pull_request:\s*$/m);
  assert.match(workflow, /Require trusted default-branch control/);
  assert.match(workflow, /head_sha:/);
  assert.match(workflow, /ref: \$\{\{ needs\.validate\.outputs\.reviewed_sha \}\}/);
  assert.doesNotMatch(workflow, /ref: \$\{\{ inputs\.head_sha \}\}/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(workflow, /github\.event\.pull_request/);
  assert.match(workflow, /cache-mode: none/);
  assert.match(workflow, /Verify the reviewed pull request ref is still current/);
  assert.match(workflow, /test "\$state" = "open"/);
  assert.match(workflow, /test "\$label_count" = "1"/);
  assert.match(workflow, /test "\$head_repo" = "\$\{\{ github\.repository \}\}"/);
  assert.match(workflow, /scripts\/release\/pr-stage-control\.sh/);

  assert.match(cleanup, /pull_request_target:/);
  assert.doesNotMatch(cleanup, /workflow_dispatch:/);
  assert.match(cleanup, /types: \[unlabeled, closed\]/);
  assert.deepEqual(
    [...cleanup.matchAll(/^ {10}ref: (.+)$/gm)].map((match) => match[1]),
    ["${{ github.sha }}", "${{ github.sha }}"],
  );
  assert.doesNotMatch(cleanup, /github\.event\.repository\.default_branch/);
  assert.doesNotMatch(cleanup, /ref: \$\{\{ inputs\.head_sha \}\}/);
  assert.doesNotMatch(cleanup, /github\.event\.pull_request\.head/);
  assert.doesNotMatch(cleanup, /alchemy deploy/);
  assert.match(cleanup, /alchemy destroy/);
  assert.match(cleanup, /format\('-ignored-\{0\}', github\.run_id\)/);
  assert.match(cleanup, /scripts\/release\/pr-stage-control\.sh/);

  assert.doesNotMatch(control, /prevent_self_review/);
  assert.match(control, /deployment-branch-policies/);
  assert.match(control, /protected_branches == true/);
  assert.match(control, /custom_branch_policies == true/);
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
