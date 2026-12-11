# Alchemy infrastructure foundation

Meltiply's managed Cloudflare infrastructure is moving to Alchemy. The root
[`alchemy.run.ts`](../alchemy.run.ts) entrypoint owns one `meltiply` stack and
the helpers in [`infra/alchemy`](../infra/alchemy/) own stage validation, the private
assets R2 bucket, and the two Hyperdrive configurations.

## Pinned toolchain

Alchemy packages are pinned to the exact same version in every manifest:
`2.0.0-beta.88`. Effect is pinned to `4.2.0`; do not use `4.2.1` until it has
cleared the repository's dependency cooldown. Never write `^`, `~`, `latest`,
or `catalog:` for `alchemy` or `@alchemy.run/*`: `bun run lint` rejects ranges
and divergent Alchemy versions.

## Local development

`make dev` starts PostgreSQL, the API, automation, and state Workers, the app,
and the public site. It runs [`alchemy.dev.run.ts`](../alchemy.dev.run.ts)
through `scripts/cloudflare-local/dev-stack.sh`, which also has narrower scopes:

| Command                   | Starts                                           |
| ------------------------- | ------------------------------------------------ |
| `dev-stack.sh full`       | everything above                                 |
| `dev-stack.sh backend`    | PostgreSQL and the three backend Workers         |
| `dev-stack.sh acceptance` | the backend with controlled Provider entrypoints |

The ports are 8787 (API), 3000 (app), and 4321 (public site). Change them with
`MELTIPLY_API_PORT`, `MELTIPLY_FRONTEND_PORT`, and `PUBLIC_SITE_DEV_PORT`.
A variable in your shell wins over the same name in `.env`.

R2, queues, Durable Objects, workflows, and email run inside the local runtime.
Sent mail is printed in the log and saved under `.alchemy/local/email`. The media
processor runs in Docker: set `MELTIPLY_DEV_CONTAINERS=false` to start without
it. It builds for linux/amd64; on an arm64 host without amd64 emulation, set
`ALCHEMY_LOCAL_CONTAINER_PLATFORM=host`.

`dev-stack.sh` replaces any Cloudflare credentials with placeholders, so a local
run cannot change a live account. `infra/alchemy/local-stack.ts` reads the local
settings, and the stack rejects those overrides outside `alchemy dev`.

The `.alchemy/` directory holds local data and, in plain text, the secrets from
`.env`. Git and Docker builds ignore it. Delete it to reset local state.

Alchemy keeps one registry of running local Workers per operating system user.
A second stack or test run with the same stage takes over those Worker names, and
calls between Workers can fail for up to 30 seconds after it stops.

## Stage names

Use `--stage` or `ALCHEMY_STAGE` with exactly one of these forms:

- `staging`
- `production`
- `dev_<user>` for a lowercase local user, such as `dev_openbot`
- `pr-<n>` for a positive pull request number, such as `pr-215`

Stage names use lowercase letters, digits, `-`, and `_`. A development user
has 1 to 32 characters and starts and ends with a lowercase letter or digit.
Uppercase names, `preview`, `dev` without a user suffix, `pr-0`, and zero-padded
pull request numbers are invalid. The stack validates the resolved stage before planning,
so a mistyped stage fails before any Cloudflare resource is considered.

## State store and secrets

The production configuration uses `Cloudflare.state()`: Alchemy's Cloudflare
Worker state store backed by a Durable Object, with state encrypted at rest and
its bearer token and encryption key kept in the Cloudflare Secrets Store.
Local `.alchemy/` files are runtime caches, logs, local emulator state, and
cached credentials; the directory is git-ignored and must never be committed.

Tests and offline harnesses must use `inMemoryState()`. Do not use plaintext
`localState()` for any deployed credential or resource secret; only
`alchemy.dev.run.ts` uses it. In CI, set `CI=true` and provide both `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`; Alchemy then authenticates the Cloudflare-backed state
store without relying on an interactive sign-in or a persisted local credential
cache.

## Database credentials and Hyperdrive

The stack declares two distinct Hyperdrive configurations: `DB_AUTHENTICATED`
for the RLS role and `DB_SYSTEM` for the system role. Both disable Hyperdrive
query caching. Before either resource is provisioned, the deploy verifies the
protected database roles with `scripts/lib/database-roles.mjs`: the roles must
be distinct, must connect as `meltiply_rls` and `meltiply_system`, and must not
use an administrator or unsafe RLS shape.

Provide the credentials only through these environment variables. They are read
with `Config.Redacted`, and only the password component is passed to Hyperdrive
as `Redacted<string>`; do not print, commit, or place them in plaintext state:

```sh
export MELTIPLY_AUTHENTICATED_DATABASE_URL=postgres://meltiply_rls:<password>@<host>:5432/meltiply
export MELTIPLY_SYSTEM_DATABASE_URL=postgres://meltiply_system:<password>@<host>:5432/meltiply
```

Optional `MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL` and
`MELTIPLY_DEV_SYSTEM_DATABASE_URL` override the local PostgreSQL origins used
by `alchemy dev`. `dev-stack.sh` points both at the local Compose database;
without it, `alchemy dev` uses role-named credentials on `127.0.0.1:5432`.

For `alchemy dev`, both bindings use a local PostgreSQL origin at `127.0.0.1`
instead of the deployed origin, and role verification checks those local roles.
A live dev-stage deployment verifies the deployed database URLs before
provisioning.

## Assets bucket

The stack declares the private assets bucket as `meltiply-assets-<stage>`.
It mirrors the established CORS contract for direct browser uploads (`GET` and
`PUT`, the six signed-upload headers, `etag` and `x-amz-request-id` exposed,
and a 3600 second preflight cache). Lifecycle rules abort incomplete multipart
uploads after 86400 seconds and expire objects below `staging/` after 604800
seconds. Staging and production buckets use
`RemovalPolicy.retain()`; development and pull-request buckets may be destroyed.
R2 event notification creation is optional and remains off until the event target is wired in a later worker layer.

## Queue topology

The stack owns twelve workload queues and twelve dead-letter queues. Their physical names are
`meltiply-<workload>-<stage>` and `meltiply-<workload>-<stage>-dlq`; every queue uses zero delivery
delay and a 1209600 second (14 day) message retention period. Workload queues default to
`deliveryPaused: true` so bootstrap does not consume before the automation Worker layer exists,
while DLQs always remain pullable with `deliveryPaused: false`. Staging and production queues use
`RemovalPolicy.retain()`; development and pull-request queues may be destroyed.

`MeltiplyStackConfig.queues` controls the rollout:

- `deliveryPaused` (default `true`) changes only the twelve workload queues.
- `attachConsumers` (default `false`) controls whether the twelve Worker consumers are declared.
  When enabled, the stack creates queues and DLQs first, creates `AutomationWorker` second, and
  only then attaches the consumers with `scriptName: automationWorker.workerName`. This preserves
  the producer/consumer dependency direction and avoids a queue/worker dependency cycle.

Every DLQ has an `http_pull` consumer with `batchSize: 100`, `retryDelay: 60`, and
`visibilityTimeoutMs: 300000`. When `attachConsumers` is enabled, every workload queue receives a
`worker` consumer with the workload's exact batch, concurrency, retry, wait, retry-delay,
visibility, and dead-letter-queue settings. The consumer provider is the custom
`Meltiply.Queues.Consumer` resource in `infra/alchemy/queue-consumer.ts`: it uses the distilled
Cloudflare queues API so pull consumers and worker `visibilityTimeoutMs` are represented, performs
idempotent conflict discovery and deletion, and has a local in-memory mode for offline tests.
For `analytics`, `comments`, and `token-refresh`, visibility must remain greater than the 60000 ms
provider attempt lease, matching the shared workload precondition.

## Automation Worker

The stack declares `AutomationWorker` (`workers/automation/src/alchemy.ts`) after the queue
topology and before optional worker queue consumers. It uses the shared compatibility and
observability defaults, a 300000 ms CPU limit (`cpuMs` in Alchemy's typed API, `cpu_ms` on the
Cloudflare wire), and the two cron triggers `0 * * * *` and `0 0 * * *`. Worker names are
`meltiply-automation` on staging, `meltiply-automation-production` on production,
`meltiply-automation-pr-<n>` on pull-request stages, and a collision-free DNS-safe
`meltiply-automation-dev-<owner>-<hash8>` name on development stages (matching Cloudflare's
lowercase alphanumeric/hyphen limit).

Its bindings mirror the release contract:

- `ASSETS` binds the assets bucket for R2 object storage and is omitted in S3 mode.
- `DB_SYSTEM` binds only the system Hyperdrive configuration.
- `MAIL` is a `SendEmail` binding restricted to the configured sender address.
- `REPLY_WORKFLOW` is the `ReplyWorkflow` workflow named `meltiply-reply-<dns-stage>`.
- `ASSET_WORKFLOW` is the `AssetWorkflow` workflow named `meltiply-asset-<dns-stage>`.
- `MEDIA_PROCESSOR` binds a fleet-scheduled `Cloudflare.Container` directly. The application uses
  the `workers/automation/processor` Dockerfile, `instanceType: "standard-3"`,
  `maxInstances: 4`, and `schedulingPolicy: "default"`; it is named
  `meltiply-media-processor` on staging and `meltiply-media-processor-<dns-stage>` elsewhere.
- Twelve queue producer bindings use the exact release names (`ANALYTICS_QUEUE` through
  `TOKEN_REFRESH_QUEUE`) and bind the matching `#218` queue resources.

Plain environment variables cover the release contract: environment/version/application metadata,
mail sender metadata, reporting flags, storage settings, TikTok media URL prefix, the seven provider
acceptance flags, and configured provider client IDs. R2 mode derives `R2_ACCOUNT_ID` and
`R2_BUCKET_NAME` from the managed bucket; S3 mode instead binds `OBJECT_STORAGE_PROVIDER` and the
configured `S3_*` values. Instagram and Threads engagement acceptance require the corresponding
primary provider acceptance flag, and every accepted provider validates both its non-empty client ID
and non-empty client secret during plan construction before any Cloudflare changes occur.

Secrets are read with `Config.Redacted` and therefore deploy as `secret_text`: the token encryption
key, the active R2 or S3 credential pair, and provider secrets for accepted providers. Offline and
`alchemy dev` runs use clearly local fallback values so fast tests never need live credentials;
live deploys do not use those fallbacks and require the real environment variables. Provider secrets
are required only when that provider is accepted.

Local container execution needs Docker; see [Local development](#local-development). Fast offline tests plan
the exact container and binding metadata without starting workerd, and their deploy/destroy harness
uses the automation config's `localDevMode: "external"` test override so no Docker image build is
invoked. Real `alchemy dev` keeps the default worker mode and may build the media processor image.

## API Worker

The stack declares `ApiWorker` (`workers/api/src/alchemy.ts`) after `AutomationWorker` and
`StateWorker`, and exports it as `apiWorker` for the later frontend layer. It uses the shared
compatibility and observability defaults and a 30000 ms CPU limit (`cpuMs` in Alchemy's typed API,
`cpu_ms` on the Cloudflare wire). Worker names are `meltiply-api` on staging,
`meltiply-api-production` on production, `meltiply-api-pr-<n>` on pull-request stages, and a
collision-free DNS-safe `meltiply-api-dev-<owner>-<hash8>` name on development stages. Ephemeral
stages enable workers.dev without preview URLs; staging and production keep workers.dev disabled but
enable preview URLs, matching the release-rendered API contract.

Its bindings mirror the release contract: `ASSETS` in R2 mode only, both
`DB_AUTHENTICATED` and `DB_SYSTEM` Hyperdrive configurations, a restricted `MAIL` sender binding,
the cross-script `OAUTH_STATE` Durable Object owned by `StateWorker`, and a default-entrypoint
service binding `AUTOMATION` to `AutomationWorker`. Plain variables include the shared managed
worker contract, canonical sorted comma-separated `ALLOWED_ORIGINS`, and the all-or-nothing operator
Access triple (`ACCESS_POLICY_AUD`, `ACCESS_TEAM_DOMAIN`, `OPERATOR_HOSTNAME`). API secrets are read
with `Config.Redacted` and lower to `secret_text`: `BETTER_AUTH_SECRET`, `AUTH_SETUP_SECRET`, the
shared token-encryption and object-storage credentials, and accepted-provider secrets. Both auth
secrets must be at least 32 characters. Offline and `alchemy dev` fallback secrets are local-only;
live deploys require real environment variables.

[`workers/api/src/bindings.ts`](../workers/api/src/bindings.ts) declares the platform bindings and
turns them into the Effect services `Database`, `OAuthState`, `Automation`, `OutboundMail`, and
`AssetBucket`. Handlers use these services, and the `meltiply/no-raw-api-binding` lint rule rejects
a direct read elsewhere in `workers/api/src`. The stack must supply every name in
`ApiPlatformBindings`, so a missing or wrong resource fails `bun run alchemy:type-check`. The Worker
does not validate bindings at startup; `/api/v1/ready` reports a component that is not available.

`alchemy dev` uses the same entry as the stack. Standalone Worker bundles build through
`scripts/build-worker.mjs`, which uses the same Alchemy Rolldown pipeline. Self-hosting
uses the narrow adapter in `scripts/selfhost/api.ts`; the self-host image bundles that adapter with
Alchemy's Rolldown `WorkerBundle` pipeline. Deployed configuration lives in the Alchemy stack
under `infra/alchemy`; there is no separate Wrangler configuration to drift from it.

## State Worker

The stack declares `StateWorker` (`workers/state/src/index.ts`) with
`compatibility_date = "2026-11-29"`, `nodejs_compat`, explicit logs and traces
observability (`headSamplingRate: 0.1` for traces), stage-scoped `workersDev`
(`false` on `staging` and `production`), and its SQLite-backed
`OAuthStateCoordinator` Durable Object bound as `OAUTH_STATE`. Keeping the
binding name (`OAUTH_STATE`), class name (`OAuthStateCoordinator`), and
`storage: "sqlite"` preserves the `v1` SQLite migration history.

`workers/state` tests run through Node unit/storage-invariant tests and the
Alchemy test harness (`bun run --filter @meltiply/state-worker test`).

## Frontends

The stack declares `FrontendApp` (the app SPA with its Worker, bound to
`ApiWorker` as `API`) and `PublicSite` (the static public site), and exports them
as `frontendApp` and `publicSite`. Both are in
[`infra/alchemy/frontends.ts`](../infra/alchemy/frontends.ts).

Names are `meltiply-frontend-<stage>` and `meltiply-public-<stage>`, except the
production public site, which is `meltiply-public`. A `dev_*` stage uses the same
DNS-safe suffix as the other Workers, for example
`meltiply-frontend-dev-openbot-e52f9746` for `dev_openbot`.

`MeltiplyStackConfig.frontends` holds `version` and the optional `appUrl` and
`publicSiteUrl`. A change to either URL rebuilds the sites that use it. Alchemy
builds ignore `APP_URL` and `PUBLIC_SITE_URL` from the deploy environment and the
root `.env`.

Both URLs are unset by default. The app then uses its own origin, and the public
site links to `https://app.meltiply.com`. The app sends its API requests to
`appUrl`, so do not copy `api.appUrl` into it unless that URL serves this stage.

The app ignores a loopback `appUrl`. Outside `alchemy dev`, the public site
ignores loopback values for both URLs.

Keep the `meltiply:unbundled-node-prerender` plugin in
`frontend/public/astro.config.mjs`. Without it, `alchemy dev` can start with every
public page blank.

## Offline verification

These checks run without Cloudflare credentials:

```sh
bun run alchemy:type-check
bun run test:alchemy
bun x alchemy --help
```

`bun run test:alchemy` exercises bucket and Hyperdrive construction through
Alchemy's test harness with `inMemoryState()`, including dev-stage destroy,
protected-stage retention behavior, cache-disabled Hyperdrive settings, role
validation, redaction of the test password, exact queue topology parity, both
`attachConsumers` modes, DLQ pull consumers, mocked consumer-provider CRUD,
diff, conflict, adoption, and idempotent-delete behavior, Automation Worker
naming/bindings/crons/CPU limits, secret-to-`secret_text` lowering, consumer
dependency ordering, API Worker bindings/secrets/invariants, API health from the in-memory local
worker, and deploy/destroy without a Docker build. It also builds both
frontends and uploads them to an in-process stand-in for the Cloudflare API.

## Deferred live Cloudflare verification

Run these commands only when a live Cloudflare API token is available. They
are verification commands, not part of offline CI, and their results must not
be reported until they have actually run:

```sh
export MELTIPLY_AUTHENTICATED_DATABASE_URL=postgres://meltiply_rls:<password>@<host>:5432/meltiply
export MELTIPLY_SYSTEM_DATABASE_URL=postgres://meltiply_system:<password>@<host>:5432/meltiply
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy state bootstrap --backend cloudflare --profile default
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy plan --stage "dev_${USER}" --detailed
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy deploy --stage "dev_${USER}" --yes
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> CI=true bun x alchemy destroy --stage "dev_${USER}" --yes
```

Use a development stage first. `dev_${USER}` is valid only when `$USER` is
already lowercase and matches the development stage contract; otherwise pass an
explicit lowercase stage such as `dev_openbot`.

## First install of staging and production

There is no pre-existing Terraform/Wrangler-owned installation to take
over: the first Alchemy release creates every staging and production
resource fresh, under the physical names pinned in `infra/alchemy/`
(see the resource sections above and the identity tests in
`infra/alchemy/physical-identities.test.ts`). A first install is
an ordinary bootstrap release through the protected flow in
[Alchemy release and rollback](alchemy-release.md): configure the GitHub
environment protections and secrets it lists, bootstrap the Alchemy
state store once per account, then dispatch with
`deployment_mode: bootstrap`. The reviewed plan creates the resources;
rollout, smoke, and rollback follow the release document.
