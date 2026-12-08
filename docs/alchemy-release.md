# Alchemy release and rollback

Alchemy is the managed infrastructure executor. The credentials stack in
`alchemy.credentials.run.ts` mints one account-owned Cloudflare token per
protected GitHub environment and stores it as the environment-scoped
`CLOUDFLARE_API_TOKEN` Actions secret. The token cannot mint further API
tokens. Run that bootstrap only from a trusted operator checkout; never from
pull-request CI.

## Protected release flow

`.github/workflows/alchemy-release.yml` is manual-only. Before any secret is
used, a secret-free `protection` job reads the GitHub environment through the
REST API and fails closed unless it has an active `required_reviewers` rule.
The selected `staging` or `production` environment must therefore exist and
name at least one required reviewer before the workflow can run. Enable
preventing self-review where the repository has more than one release operator.

The protected flow is then:

1. **Plan approval and plan.** A reviewer approves the `plan` job. The job
   creates schema-version-2 release input, verifies the exact clean checkout,
   runs `alchemy plan` with the same rollout configuration as deployment, and
   uploads the raw plan plus its SHA-256 digest.
2. **Release approval and proof.** A reviewer inspects that artifact and
   approves the separate `release` job. The job reads GitHub's workflow-run
   approval history with `actions: read` and records the real reviewer login,
   never the dispatcher or `GITHUB_ACTOR`, in evidence bound to the commit,
   environment, and plan digest.
3. **Revalidation and mutation.** Immediately before database or Cloudflare
   mutation, the job regenerates the Alchemy plan with the same release input
   and rollout environment and fails closed if its digest differs from the
   reviewed artifact. It then verifies database roles, creates the Neon
   restore point, applies only the required expand/bootstrap migrations,
   deploys through Alchemy, and smokes `/api/v1/health`.

The release input contains no credentials or database URLs. All secrets stay
in GitHub environment secrets. Evidence files are uploaded as artifacts.

## Gradual rollout

Use 5, 25, 50, then 100 percent. Every step is a separate manual workflow run
with its own reviewed plan and protected approval. The deploy command sets
`MELTIPLY_API_ROLLOUT_PERCENTAGE`; the API Worker uses Cloudflare gradual
deployments. Queue consumers are attached while delivery remains paused below
100 percent; the 100 percent step unpauses delivery. Custom domains are part of
the same declarative stack rather than a separate Terraform cutover.

Cloudflare sends the first deployment of a new Worker script to 100 percent.
For a bootstrap, the database bootstrap phase and health smoke are therefore
completed before real production traffic is attached by DNS/operator access.
Do not advance a rollout after any failed step.

## Rollback

Rollback is routing first, never database contraction:

1. Redeploy the last known-good commit at the current percentage, or at 100
   when the bad version already reached 100.
2. Pause Queue delivery with `MELTIPLY_QUEUE_DELIVERY_PAUSED=true` when async
   work is unsafe.
3. Repair PostgreSQL forward. Do not drop columns or rows as part of traffic
   rollback.
4. Keep plan, approval, restore-point, migration, deployment, and smoke
   evidence until acceptance.

## Pull request stages

`pr-<n>` stages are opt-in and never run from pull-request-controlled workflow
YAML. `.github/workflows/alchemy-pr-stages.yml` has only trusted control
triggers:

1. **Manual deploy or destroy.** An operator runs `workflow_dispatch` from the
   trusted default branch with an action, a positive pull-request number, and
   for deploy the reviewed 40-character head SHA. The secret-free preflight
   reads the pull request through the GitHub API and fails closed unless it is
   a same-repository open pull request whose current head exactly matches that
   SHA and which still carries `alchemy-pr-stage`. It also reads the
   `pull-request` environment and fails closed unless active
   `required_reviewers` protection exists. The environment must be configured
   manually in GitHub with at least one required reviewer; enable preventing
   self-review where possible.
2. **Trusted teardown.** `pull_request_target` listens only for `closed` and
   for removal of `alchemy-pr-stage`. That workflow definition comes from the
   default branch. It never deploys and never checks out pull-request code.
   When the protected `pull-request` environment is configured, the destroy
   job checks out only the trusted default branch and destroys exactly
   `pr-<n>`. When that protection is not configured, teardown skips cleanly so
   ordinary pull-request closes do not fail on repositories that do not use
   optional stages; an operator can still run manual destroy after configuring
   protection. Missing Cloudflare credentials inside the protected environment
   also produce a skipped, successful destroy rather than a false failure.

Only the manual deploy job checks out untrusted pull-request code, and it does
so only after the protected environment approval. Before installing or
deploying it verifies again that the checked-out SHA is both the reviewed SHA
and the pull request's current head. Stage credentials must live only in the
`pull-request` environment and must be ephemeral credentials for throwaway
stages, never the staging or production credentials. Fork pull requests are
rejected by the same-repository preflight check.
