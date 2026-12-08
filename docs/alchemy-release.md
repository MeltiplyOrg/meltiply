# Alchemy release and rollback

The managed release path uses Alchemy as the infrastructure executor. The
release credentials stack in `alchemy.credentials.run.ts` mints one
account-owned Cloudflare token per protected GitHub environment and stores it
as the environment-scoped `CLOUDFLARE_API_TOKEN` Actions secret. The token has
only the Worker, R2, Hyperdrive, Queue, container, observability, Secrets
Store, Access, DNS, zone-read, and WAF permissions needed by the declared
stack; it cannot mint further API tokens.

## Credentials bootstrap

Run the credentials stack only from a trusted operator checkout with a
bootstrap token that itself has API Tokens Write permission:

```bash
CLOUDFLARE_ACCOUNT_ID=<account-id> \
GITHUB_REPOSITORY_OWNER=MeltiplyOrg \
GITHUB_REPOSITORY_NAME=meltiply \
CLOUDFLARE_ZONE_ID=<zone-id> \
bun x alchemy deploy --config alchemy.credentials.run.ts --stage production --yes
```

Use the matching GitHub authentication token in `GITHUB_TOKEN` or `gh`.
Rotation is a redeploy of the same stack. Removing the stack disables and
deletes the managed token and GitHub secret according to the provider
lifecycle. Do not run this bootstrap from pull-request CI.

## Staged release

`.github/workflows/alchemy-release.yml` is manual-only. The plan job validates
the environment, commit SHA, and rollout step, then runs `alchemy plan`. The
deploy job is bound to the GitHub environment with the same name, so the
environment's reviewers are the approval gate. It runs `alchemy deploy` for
`staging` or `production` and then checks the public health contract.

Use the rollout steps in order: 5, 25, 50, 100. Each deploy sets
`MELTIPLY_API_ROLLOUT_PERCENTAGE`; the API Worker uses Cloudflare gradual
deployments, so the newly uploaded version receives exactly that percentage
and the stable version keeps the remainder. Queue consumers stay paused until
the 100% step. Database expansion migrations must run before the first code
step that needs them; contraction remains a later release after rollback is no
longer needed.

If any step fails, stop the sequence. Do not advance the percentage.

## Rollback

Rollback is routing first, never database contraction:

1. Redeploy the last known-good commit at the current percentage, or at 100
   when the bad version already reached 100.
2. If the bad version is still below 100, deploy the last good commit at 100;
   Cloudflare shifts all traffic away from the bad canary.
3. Set `MELTIPLY_QUEUE_DELIVERY_PAUSED=true` and deploy if asynchronous work
   is unsafe, then repair or expand the schema forward.
4. Keep snapshot, migration, deployment, and smoke evidence until acceptance.
   Never roll back PostgreSQL by deleting columns or rows during traffic
   rollback.

Pull request stages use `.github/workflows/alchemy-pr-stages.yml`: opened,
reopened, and synchronized pull requests deploy `pr-<n>`; closing the pull
request destroys exactly that stage.
