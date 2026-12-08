# Alchemy release and rollback

Alchemy is the managed infrastructure executor. The credentials stack in
`alchemy.credentials.run.ts` mints one account-owned Cloudflare token per
protected GitHub environment and stores it as the environment-scoped
`CLOUDFLARE_API_TOKEN` Actions secret. The token cannot mint further API
tokens. Run that bootstrap only from a trusted operator checkout; never from
pull-request CI.

## Protected release flow

`.github/workflows/alchemy-release.yml` is manual-only and has two protected
jobs for the selected GitHub environment:

1. **Plan approval and plan.** A reviewer approves the `plan` job. The job
   creates schema-version-2 release input, verifies the exact clean checkout,
   runs `alchemy plan`, and uploads the raw plan plus its SHA-256 digest.
2. **Release approval and mutation.** A reviewer inspects that artifact and
   approves the separate `release` job. The job records GitHub environment
   approval evidence bound to the commit, environment, and plan digest. It
   then verifies database roles, creates the Neon restore point, applies only
   the required expand/bootstrap migrations, deploys through Alchemy, and
   smokes `/api/v1/health`.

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

`pr-<n>` stages are opt-in. A same-repository pull request needs the
`alchemy-pr-stage` label, and the `pull-request` GitHub environment must
contain the Cloudflare and database credentials. Fork pull requests never run
the stage workflow. Closing the pull request destroys exactly `pr-<n>` when
credentials are configured; missing credentials produce a skipped, successful
CI job rather than a false failure.
