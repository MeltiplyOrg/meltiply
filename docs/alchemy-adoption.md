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

Bootstrap the Alchemy state store once per account before the first
staging plan, from a trusted operator checkout:

```sh
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true \
  bun x alchemy state bootstrap --backend cloudflare --profile default
```

## Step 0: Freeze and record the starting point

1. Announce the window. Stop Terraform applies and Wrangler deploys for
   staging.
2. Pause queue delivery if it is not already paused, and record the live
   values of every flag in the next table from Terraform plan output.

## Step 1: Capture live values (read-only)

Initialize the staging installation against its real backend, then export
evidence without applying:

```sh
.bin/tofu -chdir=infra/cloudflare init \
  -reconfigure \
  -backend-config=/protected/meltiply/staging/backend.hcl
MELTIPLY_IAC_TFVARS=/protected/meltiply/staging/foundation.tfvars bun run iac:check
.bin/tofu -chdir=infra/cloudflare state pull > /protected/meltiply/staging/state-backup.json
shasum -a 256 /protected/meltiply/staging/state-backup.json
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
| `MELTIPLY_OPERATOR_ACCESS_ENABLED`, `MELTIPLY_OPERATOR_HOSTNAME`, `MELTIPLY_OPERATOR_EMAIL_DOMAINS` | Operator Access variables                                                                                 |
| `MELTIPLY_AUTHENTICATED_DATABASE_URL`, `MELTIPLY_SYSTEM_DATABASE_URL`                               | The same URLs used by `bun run hyperdrive:bootstrap`                                                      |

## Step 3: Plan and pass the zero-replacement gate

```sh
node scripts/release/adoption-plan.mjs --stage staging
```

This runs `alchemy plan --adopt --stage staging --detailed --no-input`,
prints the action counts as JSON, and exits nonzero unless `replace`,
`delete`, and `orphaned` are all zero. Review the full detailed plan
artifact, not just the counts:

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

## Step 4: Apply (approval required)

Prefer the protected release workflow so the reviewed plan digest binds
the deployment: dispatch `Alchemy release` with `environment: staging`,
`deployment_mode: bootstrap`, `adopt_existing: true`, and percentages
5, 25, 50, then 100. Each step revalidates the plan digest, keeps queue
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

Compare against the Step 1 record while delivery is still paused:

- [ ] Queue message counts are unchanged per queue; each DLQ still has
      exactly one `http_pull` consumer.
- [ ] `OAuthStateCoordinator` still answers through the API (session and
      OAuth state checks pass) and the automation Worker still hosts
      `MediaProcessorContainer` under the same migration history.
- [ ] Workflow instances that were running for `meltiply-reply-staging`
      are still listed with the same identities.
- [ ] R2 object count matches and the sampled object checksum is
      unchanged; bucket CORS and lifecycle rule IDs are unchanged.
- [ ] Alchemy returns the same Hyperdrive configuration IDs as the
      Terraform outputs recorded in Step 1.
- [ ] `staging.meltiply.com` serves over TLS, the rate-limit ruleset is
      present, managed WAF (when configured) executes, and an operator
      Access sign-in succeeds.
- [ ] Deployed Worker versions are recorded for rollback.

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
3. Revoke the staging `TF_HTTP_*` credentials and confirm no automated job
   applies the staging installation any more.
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
