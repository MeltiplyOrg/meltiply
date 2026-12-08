import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAlchemyReleaseSteps,
  pullRequestStageCommands,
  rolloutPercentages,
  validatePullRequestStage,
} from "./alchemy-release.mjs";

const sha = "a".repeat(40);

test("release steps deploy through Alchemy with migration first and smoke after each rollout", () => {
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
    assert.deepEqual(steps[1].command, [
      "bun",
      "x",
      "alchemy",
      "deploy",
      "--stage",
      "production",
      "--yes",
    ]);
    assert.equal(steps[1].env.MELTIPLY_API_ROLLOUT_PERCENTAGE, String(percentage));
  }
});

test("release input rejects legacy environments, malformed shas, and non-step percentages", () => {
  for (const input of [
    { environment: "preview", gitSha: sha, percentage: 5 },
    { environment: "staging", gitSha: "bad", percentage: 5 },
    { environment: "staging", gitSha: sha, percentage: 10 },
  ]) {
    assert.throws(() => buildAlchemyReleaseSteps(input), /environment|gitSha|percentage/);
  }
});

test("pull request stages are positive canonical pr stages with deploy and destroy commands", () => {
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
