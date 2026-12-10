import { z } from "zod";

import { readBoundedJsonResponse } from "./release-http.mjs";

const repositoryPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]+$/;
const environmentNamePattern = /^[a-z][a-z0-9-]{0,63}$/;
const maximumResponseBytes = 256 * 1024;

const environmentSchema = z
  .object({
    deployment_branch_policy: z
      .object({
        custom_branch_policies: z.boolean(),
        protected_branches: z.boolean(),
      })
      .nullish(),
    name: z.string().min(1),
    protection_rules: z.array(z.looseObject({ type: z.string() })),
  })
  .loose();

const reviewerRuleSchema = z
  .object({
    prevent_self_review: z.boolean().optional(),
    reviewers: z.array(z.looseObject({ type: z.enum(["Team", "User"]) })).min(1),
    type: z.literal("required_reviewers"),
  })
  .loose();

const deploymentBranchPoliciesSchema = z.object({
  branch_policies: z.array(
    z
      .object({
        name: z.string().min(1),
        type: z.enum(["branch", "tag"]),
      })
      .loose(),
  ),
  total_count: z.number().int().min(0),
});

const approvalSchema = z.array(
  z
    .object({
      environments: z.array(z.looseObject({ name: z.string().min(1) })).min(1),
      state: z.enum(["approved", "pending", "rejected"]),
      user: z.looseObject({ login: z.string().min(1) }),
    })
    .loose(),
);

function validateRepository(repository) {
  if (!repositoryPattern.test(repository)) {
    throw new TypeError("GITHUB_REPOSITORY must be owner/repository");
  }
  return repository;
}

function validateEnvironmentName(environmentName) {
  if (!environmentNamePattern.test(environmentName)) {
    throw new TypeError("GitHub environment name is invalid");
  }
  return environmentName;
}

export function assertDeploymentBranchRestriction(policy, branchPoliciesPayload) {
  if (!policy) {
    throw new TypeError("GitHub environment has no deployment branch restriction");
  }
  if (policy.protected_branches === true) {
    throw new TypeError(
      'GitHub environment must use a custom deployment branch policy exactly matching "master"; protected-branches mode is not sufficient',
    );
  }
  if (policy.protected_branches === false && policy.custom_branch_policies === true) {
    if (!branchPoliciesPayload) {
      throw new TypeError(
        'GitHub environment custom deployment branches must be exactly the "master" branch',
      );
    }
    const policies = deploymentBranchPoliciesSchema.parse(branchPoliciesPayload);
    const branchRules = policies.branch_policies.filter((rule) => rule.type === "branch");
    if (
      policies.total_count !== 1 ||
      branchRules.length !== 1 ||
      branchRules[0].name !== "master"
    ) {
      throw new TypeError(
        'GitHub environment custom deployment branches must be exactly the "master" branch',
      );
    }
    return "master";
  }
  throw new TypeError("GitHub environment deployment branch restriction is inconsistent");
}

export function assertRequiredReviewerProtection(payload, environmentName, branchPoliciesPayload) {
  validateEnvironmentName(environmentName);
  const environment = environmentSchema.parse(payload);
  if (environment.name !== environmentName) {
    throw new TypeError(`GitHub environment response was not for ${environmentName}`);
  }
  const rules = environment.protection_rules.filter((rule) => rule.type === "required_reviewers");
  if (rules.length !== 1) {
    throw new TypeError(`GitHub environment ${environmentName} has no required-reviewer rule`);
  }
  const rule = reviewerRuleSchema.parse(rules[0]);
  const deployment_branch_restriction = assertDeploymentBranchRestriction(
    environment.deployment_branch_policy,
    branchPoliciesPayload,
  );
  return {
    deployment_branch_restriction,
    // Record the environment's actual setting. Self-review prevention is
    // not required: a solo maintainer approves their own run, so the
    // reviewer list must hold only trusted maintainers.
    prevent_self_review: rule.prevent_self_review ?? false,
    reviewer_count: rule.reviewers.length,
    required_reviewers: true,
  };
}

export function approvedEnvironmentActors(payload, environmentName) {
  validateEnvironmentName(environmentName);
  const approvals = approvalSchema.parse(payload);
  const actors = [
    ...new Set(
      approvals
        .filter(
          (approval) =>
            approval.state === "approved" &&
            approval.environments.some((environment) => environment.name === environmentName),
        )
        .map((approval) => approval.user.login),
    ),
  ];
  if (actors.length === 0) {
    throw new TypeError(`no approved GitHub deployment review exists for ${environmentName}`);
  }
  return actors;
}

async function githubApi({ fetchImpl = fetch, pathname, token }) {
  const bearer = z
    .string()
    .min(1, "GITHUB_TOKEN is required for GitHub environment verification")
    .parse(token);
  const response = await fetchImpl(new URL(`https://api.github.com${pathname}`), {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${bearer}`,
      "X-GitHub-Api-Version": "2026-03-10",
    },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new TypeError(`GitHub API request failed with status ${response.status}`);
  }
  return readBoundedJsonResponse(response, maximumResponseBytes, "GitHub API response");
}

export async function verifyGithubEnvironmentProtection({
  environmentName,
  fetchImpl,
  repository,
  token,
}) {
  validateRepository(repository);
  const encoded = encodeURIComponent(validateEnvironmentName(environmentName));
  const payload = await githubApi({
    fetchImpl,
    pathname: `/repos/${repository}/environments/${encoded}`,
    token,
  });
  const environment = environmentSchema.parse(payload);
  const branchPolicies =
    environment.deployment_branch_policy?.custom_branch_policies === true
      ? await githubApi({
          fetchImpl,
          pathname: `/repos/${repository}/environments/${encoded}/deployment-branch-policies?per_page=100`,
          token,
        })
      : undefined;
  return assertRequiredReviewerProtection(payload, environmentName, branchPolicies);
}

export async function fetchGithubEnvironmentApproval({
  environmentName,
  fetchImpl,
  repository,
  runId,
  token,
}) {
  validateRepository(repository);
  if (!/^\d+$/.test(String(runId))) throw new TypeError("GITHUB_RUN_ID must be numeric");
  const payload = await githubApi({
    fetchImpl,
    pathname: `/repos/${repository}/actions/runs/${runId}/approvals`,
    token,
  });
  return { actors: approvedEnvironmentActors(payload, environmentName) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, environmentName] = process.argv.slice(2);
  if (command !== "verify-protection" || !environmentName) {
    throw new TypeError("usage: github-environment.mjs verify-protection <environment>");
  }
  console.log(
    JSON.stringify(
      await verifyGithubEnvironmentProtection({
        environmentName,
        repository: process.env.GITHUB_REPOSITORY,
        token: process.env.GITHUB_TOKEN,
      }),
    ),
  );
}
