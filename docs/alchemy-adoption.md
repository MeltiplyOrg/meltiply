# Alchemy adoption cutover

This runbook moves one managed environment (`staging` here; `production`
follows the same procedure with the differences in
[Production](#production-differences)) from OpenTofu/Wrangler ownership to
Alchemy ownership by **adoption**: Alchemy takes over the existing physical
resources in place. Nothing is recreated. The apply is allowed to run only
when the reviewed plan shows zero replacements, zero deletions, and zero
orphaned resources.

This document is a procedure, not evidence that a live cutover has run. Do
not report adoption as done until the plan counts, apply, smoke, and
no-loss checks below have actually run against the live account.

Related documents: [Alchemy infrastructure](alchemy.md),
[Alchemy release and rollback](alchemy-release.md), and
[release acceptance](release-acceptance.md). The Terraform side is described
in [Cloudflare infrastructure](../infra/cloudflare/README.md).

## Safety rules

- Read-only until the apply step. Plans never mutate cloud resources;
  adoption state stays in memory until apply.
- The zero-replacement gate is a hard stop, not a warning. Any `replace`,
  `delete`, or `orphaned` count above zero means a name, jurisdiction, or
  setting mismatch. Stop, fix the mismatch, and replan. Never hand-edit
  Alchemy state or Terraform state to force a plan through.
- Never run `alchemy destroy` against an adopted staging or production
  stage. Destroy would delete adopted Workers, rulesets, and Access
  resources even where queues and the bucket are retained.
- Queue delivery stays paused from before the plan until the final
  rollout step passes smoke. Pausing first makes queue counts comparable
  and stops consumers from racing the cutover.

## Resource inventory and adoption identity

Alchemy finds each existing resource by its physical name (or, for
zone-scoped and account-scoped singletons, by zone/phase or domain). The
table is the contract; `infra/alchemy/adoption.test.ts` pins the names.

| Terraform/Wrangler resource                    | Staging physical identity                                                     | Alchemy resource                                                            | Adoption notes                                                                                                                                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queues (12 workloads)                          | `meltiply-<workload>-staging`                                                 | `Cloudflare.Queues.Queue` per workload                                      | Settings must match: delivery delay 0, retention 1209600 s, `deliveryPaused` from the live installation.                                                                                       |
| Dead-letter queues (12)                        | `meltiply-<workload>-staging-dlq`                                             | `Cloudflare.Queues.Queue` per workload                                      | Same settings, always unpaused.                                                                                                                                                                |
| DLQ pull consumers (12)                        | One `http_pull` consumer per DLQ                                              | `Meltiply.Queues.Consumer`                                                  | Adopted by queue ID plus consumer type.                                                                                                                                                        |
| Worker consumers (12, optional)                | `<workload>` consumer bound to `meltiply-automation`                          | `Meltiply.Queues.Consumer`                                                  | Adopted when `MELTIPLY_ATTACH_QUEUE_CONSUMERS=true`; settings mirror the Terraform workload table exactly.                                                                                     |
| R2 bucket                                      | `meltiply-assets-staging`                                                     | `Assets` bucket                                                             | CORS rule `direct-browser-upload`, lifecycle rules `abort-incomplete-multipart` and `expire-staging-objects`. Jurisdiction is immutable: a mismatch plans a replacement and the gate stops it. |
| Hyperdrive configurations (2, bootstrap-owned) | `meltiply-authenticated-staging`, `meltiply-system-staging`                   | `DB_AUTHENTICATED`, `DB_SYSTEM` connections                                 | Found by name. Caching disabled and connection limit 20 on both sides. The IDs in Terraform outputs must equal the IDs Alchemy returns after adoption.                                         |
| API Worker (Wrangler)                          | `meltiply-api`                                                                | `ApiWorker`                                                                 | Update in place; new versions deploy to the same script.                                                                                                                                       |
| Automation Worker (Wrangler)                   | `meltiply-automation`                                                         | `AutomationWorker`                                                          | Owns crons `0 * * * *` and `0 0 * * *`.                                                                                                                                                        |
| State Worker (Wrangler)                        | `meltiply-state`                                                              | `StateWorker`                                                               | Hosts the `OAuthStateCoordinator` Durable Object.                                                                                                                                              |
| Frontend Worker (Wrangler)                     | `meltiply-frontend-staging`                                                   | `FrontendApp`                                                               | Serves the app origin and proxies `/api/*`.                                                                                                                                                    |
| Public site                                    | `meltiply-public-staging`                                                     | `PublicSite`                                                                | No Terraform predecessor. A `create` in the adoption plan is expected and allowed.                                                                                                             |
| Durable Object namespace                       | `OAuthStateCoordinator` (binding `OAUTH_STATE`, migration `v1`)               | `OAUTH_STATE` binding on `StateWorker`, cross-script binding on `ApiWorker` | Class name and SQLite storage must stay identical so the existing `v1` migration history carries over.                                                                                         |
| Durable Object (container)                     | `MediaProcessorContainer` (binding `MEDIA_PROCESSOR`, migration `v1`)         | `MediaProcessorContainer` container                                         | Container app `meltiply-media-processor`. Same class-name rule as above.                                                                                                                       |
| Workflow                                       | `meltiply-reply-staging`                                                      | `REPLY_WORKFLOW` binding                                                    | Running instances keep their identity across adoption.                                                                                                                                         |
| Custom domains (optional)                      | `staging.meltiply.com` to the frontend, `ops.staging.meltiply.com` to the API | Worker `domain` options                                                     | Only when custom domains are attached in both installations.                                                                                                                                   |
| Rate-limit ruleset                             | Zone ruleset `Meltiply API rate controls`, phase `http_ratelimit`             | `ZoneRateLimitRuleset`                                                      | One ruleset per zone phase. Staging owns zone security.                                                                                                                                        |
| Managed WAF ruleset entry (optional)           | Zone ruleset `Meltiply managed WAF`, phase `http_request_firewall_managed`    | `ZoneManagedWafRuleset`                                                     | Executes the managed ruleset ID from configuration.                                                                                                                                            |
| Access application (optional)                  | `Meltiply Staging Operations` on `ops.staging.meltiply.com`                   | `OperatorAccessApplication`                                                 | Found by domain; takeover requires the adopt flag.                                                                                                                                             |
| Access policy (optional)                       | `Meltiply Staging Operations operators`, decision `allow`, 8 h sessions       | `OperatorAccessPolicy`                                                      | Found by name; a decision change would plan a replacement and fail the gate.                                                                                                                   |

Production identities are the same shapes with the `production` suffix
(`meltiply-assets-production`, `meltiply-api-production`,
`meltiply-frontend-production`, `meltiply-public` for the public site, and
so on). The zones differ: production never owns zone security; staging
owns it for both hostnames.

## Prerequisites and credentials

No step below works around a missing credential. If a value is unavailable,
stop and name the exact secret and its holder.

| Credential or setting                                                                                                                | Holder                                                                                                                                                            | Needed for                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`                                                                                      | GitHub `staging` environment secret/variable; the token is minted by [`alchemy.credentials.run.ts`](../alchemy.credentials.run.ts) and cannot mint further tokens | Alchemy plan and deploy. A read-capable token suffices for the plan step.                                                    |
| `MELTIPLY_AUTHENTICATED_DATABASE_URL`, `MELTIPLY_SYSTEM_DATABASE_URL`                                                                | GitHub environment secrets                                                                                                                                        | The stack verifies both database roles during planning, before any resource is considered.                                   |
| Worker secrets (`BETTER_AUTH_SECRET`, `AUTH_SETUP_SECRET`, `TOKEN_ENCRYPTION_KEY`, object-storage keys, accepted-provider secrets)   | GitHub environment secrets                                                                                                                                        | Live deploys only; plans read them as redacted configuration.                                                                |
| `TF_HTTP_USERNAME`, `TF_HTTP_PASSWORD` plus `/protected/meltiply/staging/backend.hcl` and `foundation.tfvars`                        | Operator vault / protected host                                                                                                                                   | Read-only Terraform inventory and state archive only. Never commit these files.                                              |
| GitHub `staging` environment with required reviewers, self-review prevention, and **Selected branches and tags** limited to `master` | Repository administrator                                                                                                                                          | The protected release workflow; configure before storing any secret. See [Alchemy release and rollback](alchemy-release.md). |

Create the GitHub `staging` environment in this order, storing no secret
until the protection rules are in place (see
[Alchemy release and rollback](alchemy-release.md) for the exact settings):

1. Create the `staging` environment with no variables or secrets yet.
2. Require reviewers, turn on self-review prevention, and set **Selected
   branches and tags** to `master` only.
3. Add the non-secret variables: `CLOUDFLARE_ACCOUNT_ID` and the matched
   `MELTIPLY_*` values from Step 2.
4. Add the secrets: Cloudflare and Neon tokens, the database URLs, and the
   worker secrets.

Bootstrap the Alchemy state store once per account before the first
staging plan, from a trusted operator checkout. The token is the operator's
own Cloudflare API token from the operator vault, with account-level
permission to create the state store; it is never the minted GitHub
environment token and never committed:

```sh
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true \
  bun x alchemy state bootstrap --backend cloudflare --profile default
```

## Step 0: Freeze and record the starting point

Name the two people before anything runs; the same person must not hold
both roles:

- Driver (the single operator for the whole window): \_\_\_\_
- Plan-digest reviewer (reviews the saved plan artifact and digest before
  Step 4): \_\_\_\_

1. Announce the window. Stop Terraform applies and Wrangler deploys for
   staging.
2. Pause queue delivery if it is not already paused, and record the live
   values of every flag in the next table from Terraform plan output.

## Step 1: Capture live values (read-only)

Install OpenTofu, initialize the staging installation against its real
backend, and pull the state snapshot immediately after that real init,
before anything else runs. `iac:check` re-initializes with
`-backend=false`, so the archived snapshot must come from the real backend
first; archiving after it risks saving an empty state as the rollback
record. Then export the plan evidence without applying:

```sh
scripts/infra/install-opentofu.sh
.bin/tofu -chdir=infra/cloudflare init \
  -reconfigure \
  -backend-config=/protected/meltiply/staging/backend.hcl
.bin/tofu -chdir=infra/cloudflare state pull > /protected/meltiply/staging/state-backup.json
shasum -a 256 /protected/meltiply/staging/state-backup.json
CLOUDFLARE_API_TOKEN=<token> \
  MELTIPLY_IAC_TFVARS=/protected/meltiply/staging/foundation.tfvars bun run iac:check
```

`iac:check` with protected inputs runs a no-refresh, no-lock plan and
writes `infra/cloudflare/plan.json` (keep it out of version control). From
the plan, state outputs, and the Cloudflare API, record:

- `queue_delivery_paused`, `attach_queue_consumers`,
  `attach_app_custom_domains`, `enable_operator_access`.
- `protected_app_hostnames`, `rate_limit_requests_per_minute`, and
  `managed_waf_ruleset_id`.
- Bucket jurisdiction, location, and CORS origins.
- The two Hyperdrive configuration IDs from Terraform outputs.
- Both Durable Object namespace ids (`OAuthStateCoordinator`,
  `MediaProcessorContainer`).
- Access application id, AUD, policy id, and tags (`common_tags`).
- Per-queue `deliveryPaused` and the per-workload consumer settings.
- Deployed Worker versions for `meltiply-api`, `meltiply-automation`,
  `meltiply-state`, and `meltiply-frontend-staging` (rollback targets).
- Per-queue message counts, DLQ consumer list, running workflow instances
  for `meltiply-reply-staging`, and an R2 object count with one sampled
  object checksum.

Export the state snapshot above into the protected backup before any
apply. The Terraform state is the rollback ownership record until Step 7
archives it.

## Step 2: Match the Alchemy environment to live values

Set these environment values to the recorded live values before planning.
A mismatch does not just drift configuration; for immutable fields
(bucket jurisdiction, queue jurisdiction, Access decision) it plans a
replacement, which the gate in Step 3 rejects.

| Environment variable                                                                                | Live source                                                                                               |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `MELTIPLY_QUEUE_DELIVERY_PAUSED`                                                                    | `queue_delivery_paused` (the release workflow overrides this per rollout percentage)                      |
| `MELTIPLY_ATTACH_QUEUE_CONSUMERS`                                                                   | `attach_queue_consumers` (the release workflow sets `true`)                                               |
| `MELTIPLY_ATTACH_CUSTOM_DOMAINS`                                                                    | `attach_app_custom_domains` (the release workflow sets `true`)                                            |
| `MELTIPLY_APP_URL`, `MELTIPLY_ALLOWED_ORIGINS`                                                      | `app_url`, `allowed_origins` plus the app origin                                                          |
| `MELTIPLY_R2_JURISDICTION`, `MELTIPLY_R2_LOCATION_HINT`                                             | Bucket jurisdiction and location                                                                          |
| `MELTIPLY_PROTECTED_APP_HOSTNAMES`                                                                  | `protected_app_hostnames` as `staging=staging.meltiply.com,production=meltiply.com` (exact live coverage) |
| `MELTIPLY_RATE_LIMIT_REQUESTS_PER_MINUTE`                                                           | `rate_limit_requests_per_minute`                                                                          |
| `MELTIPLY_MANAGE_ZONE_SECURITY`, `MELTIPLY_MANAGED_WAF_RULESET_ID`, `CLOUDFLARE_ZONE_ID`            | Zone-security ownership inputs (staging: owner)                                                           |
| `MELTIPLY_OPERATOR_ACCESS_ENABLED`, `MELTIPLY_OPERATOR_HOSTNAME`, `MELTIPLY_OPERATOR_EMAIL_DOMAINS`, `MELTIPLY_OPERATOR_ACCESS_TAGS` | Operator Access variables, including the live `common_tags` |
| `MELTIPLY_AUTHENTICATED_DATABASE_URL`, `MELTIPLY_SYSTEM_DATABASE_URL`                               | The same URLs used by `bun run hyperdrive:bootstrap`                                                      |

## Step 3: Plan and pass the zero-replacement gate

```sh
node scripts/release/adoption-plan.mjs --stage staging \
  --out /protected/meltiply/staging/adoption-plan.txt
```

This runs `alchemy plan --adopt --stage staging --detailed --no-input`,
saves the full detailed plan to the `--out` file (mode `0600`), prints the
action counts and the plan's SHA-256 (`plan_sha256`) as JSON, and exits
nonzero unless `replace`, `delete`, and `orphaned` are all zero. Review the
saved plan file line by line against that digest, not just the counts. The
protected release workflow path saves the same artifact and digest as
release evidence (`alchemy-plan.txt` plus `alchemy-plan-evidence.json`),
and its plan and revalidation steps run the same zero-replacement gate
whenever `adopt_existing` is set.

- Existing resources appear as `adopted` or `update`.
- `create` is expected only for genuinely new resources (the public site)
  and for optional resources that were never attached.
- Any `replace`, `delete`, or `orphaned` entry stops the cutover. The
  usual causes are a jurisdiction or location mismatch, a renamed
  physical resource, or an Access decision change. Fix the environment
  from Step 2 and replan; do not edit state.

Common plan failures:

| Failure                                                | Cause                                                               | Fix                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `OwnedBySomeoneElse` on a Worker or Access application | The adopt flag is missing                                           | Use the gate script or a release input with `adopt_existing: true`; never waive ownership checks by renaming.                 |
| Bucket plans a replacement                             | Jurisdiction or location differs from the live bucket               | Set `MELTIPLY_R2_JURISDICTION` / `MELTIPLY_R2_LOCATION_HINT` from Step 1.                                                     |
| Hyperdrive plans a create                              | A config with the expected name does not exist, or duplicates exist | Resolve by exact name as the bootstrap script does; duplicates fail closed there and must be cleaned up by an operator first. |
| Durable Object migration error                         | Class name or binding name differs from the live `v1` migration     | Keep `OAuthStateCoordinator`/`OAUTH_STATE` and `MediaProcessorContainer`/`MEDIA_PROCESSOR` identical.                         |
| Queue consumer conflict                                | Consumer is bound to a different script name                        | The automation Worker name must be `meltiply-automation` on staging.                                                          |

## Pre-apply proof checklist (audit gate)

Step 4 cannot start until every row below is flipped from "not proven" to
proven by the saved plan artifact, the identity table, and the settings
diff, reviewed by one named reviewer against the plan digest. "Proven in
code/tests" means the local stack and tests pin the safe value; it never
means the live account has been checked. No live plan has been run for this
procedure yet, so every live column starts as **not proven**.

| #   | Must prove before apply                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Proven in code/tests                                                                                                                                                                    | Not proven until the live plan                                                                                                                                                                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Hyperdrive ids adopted, not recreated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Names `meltiply-{authenticated,system}-<stage>` pinned; caching disabled and `originConnectionLimit` 20 in both configs; origin roles enforced distinct (`meltiply_rls`/`meltiply_system`)                                                                 | Planner binds the existing config ids; live origin host/db/role (redacted compare), caching, and connection limit all match before apply                                                                                                               |
| 2   | Durable Object classes, storage, and migrations unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `OAuthStateCoordinator` and `MediaProcessorContainer` sqlite `v1` pinned against the Wrangler configs; container `standard-3`, max 4 instances                                                                                                        | Same class names and live namespace ids on `meltiply-state`/`meltiply-state-production`; no new migration tag drops a class                                                                                                                           |
| 3   | Workflow identity unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Class `ReplyWorkflow`, name `meltiply-reply-<stage>` pinned; staging name matches the live Wrangler name                                                                                                                                              | Plan shows no workflow delete; running instances accounted for by name                                                                                                                                                                             |
| 4   | Queues (24) and consumers (24): names, settings, and `deliveryPaused`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Queue/DLQ names, delivery delay 0, retention 1209600 s pinned; per-workload consumer settings pinned, including `visibilityTimeoutMs > 60000` for analytics, comments, and token-refresh; DLQ pull consumers `http_pull`, batch 100, retry delay 60, visibility 300000; `QueueConsumer` adopts by matching consumer | Live paused state per queue equals the matched env (Alchemy default is paused); plan shows no consumer delete-and-recreate, or a paused/drained window exists; backlog and DLQ depth snapshotted before and after                                     |
| 5   | R2 bucket kept in place                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Name, CORS (`direct-browser-upload`), and lifecycle rule ids pinned; jurisdiction/location are env-matchable (`MELTIPLY_R2_JURISDICTION`, `MELTIPLY_R2_LOCATION_HINT`); event notification exists only when explicitly configured | Live jurisdiction and location match the env exactly (a mismatch replaces the bucket); CORS/lifecycle unchanged; no event notification added by surprise                                                                                            |
| 6   | Custom domains stay attached to the same Workers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `attachCustomDomains` defaults to `false`; the release workflow sets it `true`; domains attach only under that flag in the stack                                                                                                                        | Plan shows both domains adopted by the same Workers, or domains are kept out of the first apply entirely                                                                                                                                             |
| 7   | Zone rulesets adopted as the existing singletons                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Names and phases pinned (`Meltiply API rate controls`/`http_ratelimit`, `Meltiply managed WAF`/`http_request_firewall_managed`); protected-hostname coverage must include the stage hostname; rate limit, WAF ruleset id, and zone-owner flag are env-matchable | No second ruleset in either phase; live request limit, protected-hostname map, and `managed_waf_ruleset_id` match; intended zone-security value stated explicitly (staging owns by default; production must be set, not inherited)                        |
| 8   | Operator Access: same app, AUD, and policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Name, domain, 8 h session, cookie flags, and policy shape mirror Terraform; the API worker's `ACCESS_POLICY_AUD` is derived from the Access application in the stack; tags are env-matchable (`MELTIPLY_OPERATOR_ACCESS_TAGS`)                            | Same application id and AUD and same policy id adopted (a new app rotates the AUD and invalidates sessions); live tags equal the matched env                                                                                                           |
| 9   | Worker identities; public worker is the only expected create                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The four Worker script names and `meltiply-public`/`meltiply-public-<stage>` are pinned for both stages                                                                                                                                                | Public site create claims no existing domain; Cloudflare Pages projects (`meltiply`, `meltiply-ui-preview`) do not appear in the plan at all                                                                                                          |
| 10  | Secrets and crons carry over                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Automation crons `0 * * * *` and `0 0 * * *` pinned by tests; worker secrets deploy redacted, never printed                                                                                                                                          | By redacted name list only: every plain var flipped to a secret lands with the same value and none is dropped (token encryption key, auth secrets at least 32 chars, storage credentials, accepted-provider secrets); crons unchanged live               |
| 11  | Two state stores stay frozen and retained                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Queues and bucket use `RemovalPolicy.retain()` on staging/production; Terraform keeps `prevent_destroy`                                                                                                                                                 | One named driver, one plan-digest reviewer, no concurrent Terraform apply; Terraform state is not destroyed until smoke passes (#230) or the rollback lever is rehearsed (#231)          |

Minimum the saved adopt plan must prove (all seven, or Step 4 does not run):

1. A saved `alchemy plan` artifact with digest, reviewed line by line: zero
   deletes, zero replacements/recreates, zero renamed DO classes, workflows,
   queues, bucket, Hyperdrive configs, domains, rulesets, or Access app.
   Every planned create is listed and justified (expected: Alchemy state
   store, public site worker, credentials stack resources).
2. An identity table mapping every Terraform-managed resource to its live
   physical id and name: 24 queues, 24 queue consumers, bucket, 2 Hyperdrive
   configs, 4 workers, 2 DO namespaces, 1 workflow, 2 custom domains,
   2 rulesets, Access application and policy.
3. An empty settings diff for: per-workload consumer settings,
   `deliveryPaused` per queue, bucket jurisdiction/location/CORS/lifecycle,
   Hyperdrive origin (redacted), caching and connection limit, ruleset
   expressions and limits, Access domains/session/flags/tags, worker crons
   and binding names.
4. Data continuity evidence: queue backlog and DLQ depth before and after,
   DO namespace ids unchanged, running workflow instances accounted for,
   bucket object count and a sampled key readable after.
5. Smoke after apply: `/api/v1/health` and `/api/v1/ready`, auth JWKS,
   publish-to-queue-to-worker round trip, DLQ pull, workflow start, media
   container job, R2 signed GET/PUT with CORS preflight, operator hostname
   behind Access, rate-limit ruleset active.
6. A rollback lever that does not depend on the new stack: pause queue
   delivery, keep Terraform state/config untouched until smoke passes, take
   the Neon restore point the release flow already requires, and move no
   custom domain until workers are verified on their dev/preview names.
7. A freeze note: no Terraform apply and no Alchemy apply from two operators
   in the same window; one named driver, one reviewer of the plan digest.

For production (#231), add: the rollback lever rehearsed on staging first,
and production-specific values rechecked rather than copied (zone security
flag, WAF ruleset id, bucket jurisdiction/location, Hyperdrive ids).

## Step 4: Apply (approval required)

Prefer the protected release workflow so the reviewed plan digest binds
the deployment: dispatch `Alchemy release` with `environment: staging`,
`deployment_mode: bootstrap`, and percentages 5, 25, 50, then 100. Set
`adopt_existing: true` only on the first percentage dispatch (5%): that
dispatch adopts the existing resources and writes Alchemy state, and its
plan and revalidation steps run the zero-replacement gate. Later
percentage dispatches omit the flag and deploy as ordinary releases
against resources Alchemy now owns; never repeat `--adopt` after a
successful first apply. Each step revalidates the plan digest, keeps queue
delivery paused below 100 percent, and attaches consumers and custom
domains. Equivalent operator CLI, with the Step 2 environment exported:

```sh
bun x alchemy deploy --stage staging --adopt --yes --no-input
```

The first successful deploy writes Alchemy state for the adopted
resources. From this point Alchemy is the owner of record; do not apply
Terraform to staging again except for the read-only retirement checks in
Step 7.

## Step 5: No-loss verification

First, while delivery is still paused, compare against the Step 1 record.
Do not unpause delivery early to make a check pass: the paused comparisons
below are the comparable baseline, and the queue-driven checks come after
them in the second group.

- [ ] Queue message counts are unchanged per queue; each DLQ still has
      exactly one `http_pull` consumer.
- [ ] `OAuthStateCoordinator` still answers through the API (session and
      OAuth state checks pass) and the automation Worker still hosts
      `MediaProcessorContainer` under the same migration history.
- [ ] Both Durable Object namespace ids (`OAuthStateCoordinator`,
      `MediaProcessorContainer`) are byte-identical to the Step 1 record,
      not just reachable under the same class names.
- [ ] Workflow instances that were running for `meltiply-reply-staging`
      are still listed with the same identities.
- [ ] R2 object count matches and the sampled object checksum is
      unchanged; bucket CORS and lifecycle rule IDs are unchanged. A probe
      object round-trips through signed PUT and signed GET with the same
      checksum, and a CORS preflight from the app origin succeeds; delete
      the probe object afterwards.
- [ ] The auth JWKS endpoint serves the signing keys, and a session issued
      after the cutover verifies against them.
- [ ] Alchemy returns the same Hyperdrive configuration IDs as the
      Terraform outputs recorded in Step 1.
- [ ] `staging.meltiply.com` serves over TLS, the rate-limit ruleset is
      present, managed WAF (when configured) executes, and an operator
      Access sign-in succeeds.
- [ ] Deployed Worker versions are recorded for rollback.

Only after the 100 percent dispatch completes and unpauses delivery, run
the queue-driven checks (workflow instances are created by the replies
queue dispatcher and media jobs arrive via the asset-processing queue
consumer, so neither can start while delivery is paused):

- [ ] A newly started workflow instance runs to completion.
- [ ] A media-processing job submitted to `MediaProcessorContainer`
      completes through the container runtime.
- [ ] A publish-to-queue-to-worker round trip completes for one workload,
      and the DLQ pull consumer still lists messages without error.

## Step 6: Smoke and release acceptance

- Run the release smoke at every rollout percentage (the workflow smoke
  step, or `bun run release:smoke` with a schema-version-2 release input).
- Complete the managed-installation items in
  [release acceptance](release-acceptance.md).
- Only the 100 percent step unpauses queue delivery. Stop the rollout on
  any failed step; do not resume queues or cron after a failed smoke.

## Step 7: Archive and retire the staging Terraform state

1. Re-run the Step 1 read-only plan. Terraform-owned resources must show
   no drift; Worker-side changes are outside Terraform scope and are
   expected after an Alchemy deploy.
2. Move the state backup, plan JSON, and checksum into protected,
   encrypted archival storage with the retention period from the release
   record. Keep the snapshot until the production cutover is complete.
3. Confirm the `TF_HTTP_*` credentials are scoped to staging only (the
   backend config's workspace/prefix and the vault entry name) before
   revoking them. If the pair is shared with production, issue
   staging-only credentials and revoke those instead of the shared pair.
   Then revoke and confirm no automated job applies the staging
   installation any more.
4. Record in the release evidence: "staging Terraform state archived and
   no longer applied", with the archive location and checksum.

Deleting the Terraform configuration from the repository is a separate
change (#233) that lands only after production adoption; it does not
delete the archived state or the remote backend.

## Rollback

Planning mutates nothing, so aborting before Step 4 is free. After an
apply, rollback is routing first and never recreates data resources:

1. Pause queue delivery again
   (`MELTIPLY_QUEUE_DELIVERY_PAUSED=true` on the next deploy, or pause
   each queue through the API).
2. Redeploy the pre-adoption Worker versions recorded in Step 1 to the
   same script names (Wrangler rollback or the deployments API). Worker
   adoption only added versions to existing scripts, so this restores the
   previous code without touching queues, bucket, Durable Objects, or
   workflows.
3. Re-run the read-only Terraform plan. Adopted resources were updated in
   place, so Terraform should still see its recorded resources; if the
   plan shows drift beyond Worker-owned bindings, stop and reconcile
   manually instead of applying either tool blindly.
4. Database changes stay forward-only: the release flow takes a Neon
   restore point before migrations and rollback never contracts the
   schema. See [Alchemy release and rollback](alchemy-release.md).
5. If Alchemy ownership must be abandoned, export and keep the Alchemy
   state, leave every adopted resource in place, and return ownership to
   Terraform from the archived state. Never destroy adopted staging
   resources to "undo" adoption.

Rehearse steps 1 to 3 on staging during the first cutover window
(pause, version rollback, read-only plan), even when the cutover itself
succeeds. Production adoption (#231) requires this rehearsal evidence.

## Production differences

Repeat Steps 0 to 7 with the production installation inputs and state,
with these changes:

- Physical names carry the `production` suffix; the frontend is
  `meltiply-frontend-production` and the public site is `meltiply-public`.
- Zone security stays owned by the staging installation. Set
  `MELTIPLY_MANAGE_ZONE_SECURITY=false` and
  `MELTIPLY_PROTECTED_APP_HOSTNAMES` to the exact live coverage
  (`staging=...,production=...`) recorded from the staging owner, so the
  production stage validates coverage without applying rulesets.
- Persistent-installation safeguards from
  [release acceptance](release-acceptance.md) apply in full: production
  adoption starts only after staging adoption, the rollback rehearsal,
  and the managed release-acceptance sign-off.
- Archive the production Terraform state the same way in Step 7. Only
  after both environments are archived may the Terraform/Wrangler
  deletion change (#233) remove the old configuration.
