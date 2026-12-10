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
REST API and fails closed unless both deployment controls are active: at
least one required reviewer and a deployment branch restriction. Self-review
prevention is **not** required: a solo maintainer approves their own run, and
anyone on the reviewer list can approve their own run, so the list must hold
only trusted maintainers. Choose **Selected branches and tags** and configure
exactly one branch policy: `master`. Do not choose **Protected branches
only**; on a repository whose `master` branch is protected by rulesets rather
than classic branch protection rules, that option can fail to restrict
deployments. The selected `staging` or `production` environment must be
configured with both controls before any secret is stored in it.

The protected flow is then:

1. **Plan approval and plan.** A reviewer approves the `plan` job. The job
   creates schema-version-2 release input, verifies the exact clean checkout,
   runs `alchemy plan` with the same rollout configuration as deployment, and
   uploads the raw plan plus its SHA-256 digest.
2. **Release approval and proof.** A reviewer inspects that artifact and
   approves the separate `release` job. The job reads GitHub's workflow-run
   approval history with `actions: read` and records the real approver login
   from that history (for a solo maintainer, their own login), never
   `GITHUB_ACTOR`, in evidence bound to the commit, environment, and plan
   digest.
3. **Revalidation and mutation.** Immediately before database or Cloudflare
   mutation, the job regenerates the Alchemy plan with the same release input
   and rollout environment and fails closed if its digest differs from the
   reviewed artifact. It then verifies database roles, creates the Neon
   restore point, applies only the required expand/bootstrap migrations,
   deploys through Alchemy, and smokes `/api/v1/health`.

The release input contains no credentials or database URLs. All secrets stay
in GitHub environment secrets. Evidence files are uploaded as artifacts.

A first install needs no adoption step: there is no pre-existing
installation to take over. Dispatch with `deployment_mode: bootstrap` at
100 percent (no existing traffic to protect, and the 100 percent smoke
verifies the release commit); the plan creates every resource fresh, and
bootstrap mode fails closed unless the reviewed plan contains only
creates (binding changes attached to those creates are allowed; any
update, replace, delete, orphan, adoption, task, or unrecognized plan
segment fails the gate).

### Staging variables and secrets (first install)

Create the two database roles on the fresh Neon database **before** the
first migration run, as the database owner (for example in the Neon SQL
editor), with operator-chosen passwords. If the roles do not exist when
the baseline migration runs, it silently skips RLS setup and the release
then fails migration verification:

```sql
CREATE ROLE meltiply_system LOGIN PASSWORD '<system-password>' BYPASSRLS;
CREATE ROLE meltiply_rls LOGIN PASSWORD '<authenticated-password>' NOBYPASSRLS;
GRANT CONNECT ON DATABASE <database> TO meltiply_system, meltiply_rls;
```

Collect every value below into one local file (mode `0600`, never
committed), validate it without printing values, then load it into the
GitHub environment in one step:

```sh
node scripts/release/load-environment.mjs --env staging --dry-run
node scripts/release/load-environment.mjs --env staging
```

Loading into `production` additionally requires `--confirm-production`
alongside `--env production`; the loader refuses a production load
without it.

`CLOUDFLARE_API_TOKEN` is deliberately not loaded by hand: the credentials
stack mints it into the environment. The loader refuses a file that
contains it.

| Name | Kind | Required first install | How to get it |
| --- | --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` | variable | yes | Cloudflare dashboard account/zone ids |
| `MELTIPLY_APP_URL` | variable | yes | `https://staging.meltiply.com` |
| `MELTIPLY_NEON_PROJECT_ID`, `MELTIPLY_NEON_BRANCH_ID` | variable | yes | Neon console project/branch ids |
| `MELTIPLY_AUTHENTICATED_DATABASE_URL`, `MELTIPLY_SYSTEM_DATABASE_URL` | secret | yes | Neon connection strings rebuilt with the `meltiply_rls` / `meltiply_system` role passwords above |
| `NEON_API_KEY` | secret | yes | Neon console, user API key |
| `BETTER_AUTH_SECRET`, `AUTH_SETUP_SECRET` | secret | yes | `openssl rand -base64 48` each (at least 32 chars enforced) |
| `TOKEN_ENCRYPTION_KEY` | secret | yes | `openssl rand -base64 32` |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | secret | yes | Cloudflare dashboard, R2 API token (S3 credentials) |
| `MELTIPLY_MANAGE_ZONE_SECURITY=false` | variable | recommended first install | On the Free zone plan the managed-WAF ruleset may be unavailable; leave `MELTIPLY_MANAGED_WAF_RULESET_ID` unset until the plan is confirmed, then revisit |
| All other `MELTIPLY_*`, provider `*_LIVE_ACCEPTED`/`*_CLIENT_ID`, `S3_*`, PostHog names | variable/secret | optional | See `optionalVariables`/`optionalSecrets` in `scripts/release/load-environment.mjs`; provider client secrets are required only when the matching `*_LIVE_ACCEPTED` flag is `true` |

A solo maintainer approves their own run: the person who dispatches the
workflow can also approve its environment jobs. Anyone on the reviewer list
can approve their own run, so keep the list to trusted maintainers only —
with a single collaborator, that is just that one person.

## Gradual rollout

Use 5, 25, 50, then 100 percent. Every step is a separate manual workflow run
with its own reviewed plan and protected approval. The deploy command sets
`MELTIPLY_API_ROLLOUT_PERCENTAGE`; the API Worker uses Cloudflare gradual
deployments. Queue consumers are attached while delivery remains paused below
100 percent; the 100 percent step unpauses delivery. Custom domains are part of
the same declarative Alchemy stack.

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

`pr-<n>` stages are opt-in. Control is split into two trusted workflows so the
automatic privileged path never contains an untrusted checkout:

1. `.github/workflows/alchemy-pr-stages.yml` runs only through manual
   `workflow_dispatch` and owns deploy plus manual destroy.
2. `.github/workflows/alchemy-pr-stage-cleanup.yml` runs only for
   `pull_request_target` `closed` and `unlabeled` events and owns automatic
   teardown.

The workflow split alone is not the security boundary: a branch can still add
or edit workflow YAML. The boundary is the `pull-request` GitHub environment.
Before storing any secret there, a repository administrator must configure
both controls:

1. at least one required reviewer (anyone on the list can approve their own
   run, so keep it to trusted maintainers only); and
2. deployment branches set to **Selected branches and tags** with exactly one
   branch policy: `master`.

The environment branch restriction is what enforces `master`-only execution of
the secret-bearing jobs. Both workflows also verify those settings through the
GitHub API and fail closed when they are absent or incomplete.

The trusted control paths are:

1. **Manual deploy or destroy.** An operator runs
   `.github/workflows/alchemy-pr-stages.yml` from `master` with an action, a
   positive pull-request number, and for deploy the reviewed 40-character head
   SHA. A secret-free first step verifies that the run is on the default
   branch, then checks out only the immutable trusted commit that started the
   run so the shared control script is trusted. The shared
   `scripts/release/pr-stage-control.sh` script validates the inputs, reads
   the pull request through the GitHub API, and fails closed unless it is a
   same-repository pull request. Deploy also requires an open pull request
   whose current head exactly matches the reviewed SHA and which still carries
   `alchemy-pr-stage`. The secret-bearing jobs consume the validator's action,
   number, reviewed-SHA, and stage outputs rather than re-reading dispatch
   inputs. The deploy job has `cache-mode: none`, so approved
   pull-request code cannot restore or poison the shared `master` Actions
   cache. After the reviewed checkout, it verifies again that the checked-out
   SHA is the reviewed SHA and that the pull request is still open,
   same-repository, labeled, and at that head before installing or deploying.
2. **Trusted automatic teardown.**
   `.github/workflows/alchemy-pr-stage-cleanup.yml` listens only for `closed`
   and for removal of `alchemy-pr-stage`. Because `pull_request_target` loads
   the workflow definition from `master`, the control script and teardown
   implementation are trusted. The workflow never deploys and never checks out
   pull-request code; both preflight and destroy check out only `github.sha`.
   For `pull_request_target`, GitHub binds that immutable SHA to the default
   branch commit that started the trusted run. Using it also keeps event JSON
   out of checkout refs. When the protected `pull-request` environment is
   configured, the destroy job destroys exactly `pr-<n>`. Teardown skips
   cleanly only when the environment does not exist or has no
   required-reviewer rule; an empty reviewer rule, API failures, and
   incomplete protection fail loudly. Missing Cloudflare credentials inside
   the protected environment produce a skipped,
   successful destroy rather than a false failure. Removal of unrelated labels
   gets a unique concurrency suffix so it cannot cancel an active deploy or
   teardown.

GitHub may block `pull_request_target` on public repositories under the
default Actions event policy. A repository administrator should allow
`pull_request_target` specifically for
`.github/workflows/alchemy-pr-stage-cleanup.yml` under **Settings > Actions >
Policies**. This is safe for this workflow because automatic teardown executes
only trusted `master` code and never checks out the pull request. If the
policy is not in place, use manual `workflow_dispatch` with `action: destroy`
as the fallback teardown path.

Only the manual deploy job checks out untrusted pull-request code, and it does
so only after the protected environment approval. Stage credentials must live
only in the `pull-request` environment and must be ephemeral credentials for
throwaway stages, never the staging or production credentials. Fork pull
requests are rejected by the same-repository preflight check.
