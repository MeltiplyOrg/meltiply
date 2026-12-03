# OpenOrange fit review

**Verdict: Partial fit with changes.** Do not adopt it as the self-host runtime or as
a replacement for `scripts/selfhost` at the reviewed version.

Most bindings Meltiply uses have a documented implementation. The media processor
container does not run, queue consumers and object storage need configuration that
differs from the managed deployment, and the release pins pre-release dependencies.

Reviewed: [OpenOrange](https://openorange.dev/docs/) documentation and
[source tag v1.0.8](https://github.com/rivet-dev/open-orange/tree/v1.0.8). This is a
reading of documentation, source and Meltiply's configuration; nothing was run.

| Status          | Meaning                                                                   |
| --------------- | ------------------------------------------------------------------------- |
| Supported       | Meltiply's usage is inside the documented surface. Not verified by a run. |
| Partial         | Documented differences affect Meltiply.                                   |
| Unsupported     | Documented as absent.                                                     |
| Needs Prototype | Undocumented, or depends on an interaction that only a run can settle.    |

## Surfaces

| Surface and configuration                                             | Bindings and triggers                                                                           | Status                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [`meltiply-api`](../../workers/api/wrangler.jsonc)                    | `ASSETS` (R2), `DB_AUTHENTICATED`, `DB_SYSTEM`, `OAUTH_STATE`, `AUTOMATION`, `MAIL`, Access     | Partial                                  |
| [`meltiply-automation`](../../workers/automation/wrangler.jsonc)      | `ASSETS`, `DB_SYSTEM`, `MEDIA_PROCESSOR`, `MAIL`, `REPLY_WORKFLOW`, 12 queue producers, 2 crons | Unsupported as written (media container) |
| [`meltiply-state`](../../workers/state/wrangler.jsonc)                | `OAUTH_STATE` SQLite Durable Object                                                             | Supported                                |
| [`frontend/app`](../../frontend/app/wrangler.jsonc)                   | Static assets with `ASSETS` binding and SPA fallback, `API` service binding in `env` blocks     | Partial                                  |
| [`frontend/public`](../../frontend/public/wrangler.jsonc)             | Assets only, `404-page`, custom domain route                                                    | Supported; the route is ignored          |
| [`meltiply-ui-preview`](../../frontend/app/wrangler.ui-preview.jsonc) | Assets with `run_worker_first: true`, Cloudflare previews                                       | Supported; `previews` is ignored         |

## Compatibility matrix

### Configuration and platform

| Meltiply usage                                         | Status      | Finding and required adaptation                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compatibility_date`, `nodejs_compat`                  | Partial     | The date is not applied; behaviour is fixed to a 2026-09-03 profile and other flags are ignored. Node APIs are always on. Meltiply's 2026-07-18 date therefore gets newer behaviour. [Compatibility](https://openorange.dev/docs/compatibility/)                                          |
| `limits.cpu_ms`, `workers_dev`, `preview_urls`, routes | Partial     | Ignored. No CPU or subrequest limit is enforced. `orange serve` does use `routes` to pick among several Workers. [Compatibility](https://openorange.dev/docs/compatibility/), [multiple Workers](https://openorange.dev/docs/bindings/multi-worker/)                                      |
| `observability` logs and traces                        | Unsupported | Ignored. Worker output goes to stdout; OTLP spans cover Durable Object requests only, not Worker handlers; Prometheus metrics listen on loopback and cover only the first Worker. [Monitoring](https://openorange.dev/docs/operations/monitoring/)                                        |
| `vars` and secrets                                     | Partial     | `vars` are baked into the image and the managed files hold release placeholders, so a deployment needs its own configuration overlay. [Deploy](https://openorange.dev/docs/deploy/)                                                                                                       |
| Cloudflare Access on `/operator/v1/*`                  | Unsupported | No Access integration. Meltiply verifies `Cf-Access-Jwt-Assertion` itself, so it works only while Access stays in front. Otherwise reuse the operator verifier in [`scripts/selfhost/api.ts`](../../scripts/selfhost/api.ts). [Compatibility](https://openorange.dev/docs/compatibility/) |
| `cf-connecting-ip` (authentication rate limits)        | Partial     | Set only when the request lacks it, so a client can choose it. The ingress must overwrite it, as `scripts/selfhost/server.mjs` does. [Rate limiting](https://openorange.dev/docs/bindings/rate-limiting/)                                                                                 |

### Data

| Meltiply usage                                    | Status          | Finding and required adaptation                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ASSETS` operations, ranges, multipart, metadata  | Supported       | Default backend keeps a whole bucket in one Rivet Actor and is slow for large objects; `preview_bucket_name` is skipped by `orange serve`. [R2](https://openorange.dev/docs/bindings/r2/)                                                                                                                                                                                   |
| Presigned upload, preview and processor URLs      | Partial         | No S3 endpoint is documented for the default backend. Use an external S3-compatible store through Meltiply's `OBJECT_STORAGE_PROVIDER=s3`, which bypasses the binding. [R2](https://openorange.dev/docs/bindings/r2/)                                                                                                                                                       |
| Conditional presigned writes and checksums        | Needs Prototype | Depends on the chosen store honouring `If-None-Match` and returning SHA-256. [R2](https://openorange.dev/docs/bindings/r2/)                                                                                                                                                                                                                                                 |
| Hyperdrive `DB_AUTHENTICATED`, `DB_SYSTEM`        | Partial         | Passes each connection string through, with no pooling or query cache. Each binding takes its own `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>`. [Hyperdrive](https://openorange.dev/docs/bindings/hyperdrive/)                                                                                                                                                 |
| `pg` driver, including TLS                        | Needs Prototype | The bundler resolves `workerd` export conditions and `navigator.userAgent` is `Cloudflare-Workers`, so `pg` should take its `cloudflare:sockets` path on Node. [Bundler](https://github.com/rivet-dev/open-orange/blob/v1.0.8/src/build/bundle-worker.ts), [navigator](https://github.com/rivet-dev/open-orange/blob/v1.0.8/packages/runtime-node/src/globals/navigator.ts) |
| Row-level security                                | Needs Prototype | Claims are set transaction-locally on separate database roles, so they should hold on direct connections. Set `DATABASE_POOL_MODE=request` as self-host does; the isolate-cached pool on a long-lived Node process is untested. [`packages/database`](../../packages/database/src/index.ts)                                                                                 |
| `OAUTH_STATE` SQLite storage, transactions, alarm | Supported       | `new_sqlite_classes` applies. Idle instances drop after 10 seconds (the coordinator keeps all state in storage); a failing alarm is dropped after 6 retries. [Durable Objects](https://openorange.dev/docs/bindings/durable-objects/)                                                                                                                                       |
| API binding to `OAUTH_STATE` with `script_name`   | Partial         | Resolves only among Workers in one `orange dev` or `orange serve`. [Multiple Workers](https://openorange.dev/docs/bindings/multi-worker/)                                                                                                                                                                                                                                   |

### Compute, messaging and delivery

| Meltiply usage                          | Status          | Finding and required adaptation                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MediaProcessorContainer`               | Unsupported     | No container image runs; `ctx.container.start()` accepts only Cloudflare Sandbox images. Drop `containers` (`standard-3` sizing and `max_instances` become limits on the processor service) and reuse the HTTP-client object in [`scripts/selfhost/automation.ts`](../../scripts/selfhost/automation.ts) with the processor service. [Sandbox and containers](https://openorange.dev/docs/bindings/sandbox/)                                                      |
| Media job lasting up to the job timeout | Needs Prototype | Long Durable Object RPC calls through the Rivet gateway are not documented.                                                                                                                                                                                                                                                                                                                                                                                       |
| Queue producers, delays, ack and retry  | Supported       | Cloudflare's size and delay quotas are not enforced. [Queues](https://openorange.dev/docs/bindings/queues/)                                                                                                                                                                                                                                                                                                                                                       |
| Queue consumer policy                   | Partial         | Managed consumers live in [OpenTofu](../../infra/cloudflare/modules/queues/main.tf), so a `consumers` block is required or messages only accumulate. `max_concurrency` is ignored (one batch per queue). `retry_delay` defaults to 0, and the local configuration does not set it. A batch redelivered after a crash keeps its attempt count, so a message that crashes the process may never dead-letter. [Queues](https://openorange.dev/docs/bindings/queues/) |
| Consumer visibility timeout             | Needs Prototype | OpenTofu sets it above the 60-second provider lease on `analytics`, `comments` and `token-refresh` ([queue module](../../infra/cloudflare/modules/queues/variables.tf)). No equivalent setting is documented.                                                                                                                                                                                                                                                     |
| Dead-letter inspection and replay       | Partial         | Dead letters wait in an ordinary queue. There is no queue CLI, so the self-host `replay` command has no equivalent without new consumer code. [Queues](https://openorange.dev/docs/bindings/queues/)                                                                                                                                                                                                                                                              |
| `REPLY_WORKFLOW`                        | Partial         | `step.do` retries and timeouts work, and `createBatch()` skips existing IDs ([source](https://github.com/rivet-dev/open-orange/blob/v1.0.8/packages/runtime-node/src/bindings/workflows/binding.ts)). The `retention` Meltiply passes is not applied, so instances and their payloads accumulate. [Workflows](https://openorange.dev/docs/bindings/workflows/)                                                                                                    |
| `AUTOMATION` and `API` service bindings | Partial         | RPC and `fetch()` work within one session. `orange deploy` ships one Worker; several need a hand-built image running `orange serve -c ...`. The app declares `API` only under `env`, so an environment must be selected. [Multiple Workers](https://openorange.dev/docs/bindings/multi-worker/)                                                                                                                                                                   |
| `MAIL` (`send_email`)                   | Supported       | Sends through `ORANGE_EMAIL_SMTP_URL` and enforces `allowed_sender_addresses`. No start-up SMTP verification is documented. [Email](https://openorange.dev/docs/bindings/email/)                                                                                                                                                                                                                                                                                  |
| Hourly and daily cron                   | Partial         | A failed run is not retried, an overlapping run is skipped and a missed tick is not run. [Cron triggers](https://openorange.dev/docs/bindings/cron-triggers/)                                                                                                                                                                                                                                                                                                     |
| Static assets, SPA and 404 fallbacks    | Partial         | Routing matches, but `_headers` is ignored, so the app loses immutable caching for `/assets/*`. [Static assets](https://openorange.dev/docs/bindings/assets/)                                                                                                                                                                                                                                                                                                     |
| Operator routes on the app hostname     | Needs Prototype | The app Worker answers unmatched requests; `/operator/*` needs a `routes` pattern on the API Worker. [Multiple Workers](https://openorange.dev/docs/bindings/multi-worker/)                                                                                                                                                                                                                                                                                       |

## Runtime and operations

| Concern   | `scripts/selfhost` today                                    | OpenOrange self-hosted                                                                                                                                                                                                                               |
| --------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution | `workerd` hosted by a Miniflare 5 alpha                     | Node.js reimplementation of the Workers API, not `workerd`                                                                                                                                                                                           |
| Services  | Runtime, PostgreSQL, processor, tunnel                      | Adds a Rivet engine with a persistent disk per instance and an object storage bucket (1 instance to try, 3 or more in production), plus external S3 for Meltiply's objects ([control plane](https://rivet.dev/docs/deploy/self-host/control-plane/)) |
| State     | SQLite and binding files on one volume                      | Rivet Actors, replicated and moved to the bucket                                                                                                                                                                                                     |
| Images    | Native amd64 and arm64                                      | `orange deploy` builds `linux/amd64` only ([source](https://github.com/rivet-dev/open-orange/blob/v1.0.8/src/commands/deploy.ts)); arm64 is Needs Prototype                                                                                          |
| Upgrade   | Replace images; one volume                                  | Upgrade the engine first and raise `RIVET_NODE_VERSION` per deploy ([checklist](https://openorange.dev/docs/operations/production-checklist/))                                                                                                       |
| Isolation | Non-root, read-only runtime container                       | Same hardening on a custom image is Needs Prototype                                                                                                                                                                                                  |
| Local dev | `scripts/cloudflare-local` on Wrangler, matching production | `orange dev` would diverge from the managed `workerd` runtime                                                                                                                                                                                        |

OpenOrange could replace the queue broker, cron ledger, queue and mail bridge, and
(with external S3) the local R2 proxy. The media processor shim, operator
authentication, header-sanitising ingress and a configuration overlay stay, and
dead-letter replay is lost.

**Limits and cold start.** Memory is the Node heap and a runner holds 4,000 awake
objects by default ([Durable Objects](https://openorange.dev/docs/bindings/durable-objects/)).
An actor must start within 45 seconds ([Rivet limits](https://rivet.dev/actors/docs/limits/));
actual cold-start latency is Needs Prototype.

**Maturity and licensing.** OpenOrange is Apache-2.0 on Apache-2.0 Rivet
([comparison](https://openorange.dev/vs-rivet/)). The project is weeks old
([repository](https://github.com/rivet-dev/open-orange)). Its published
conformance run passes 1,670 of 1,851 tests at a commit preceding v1.0.8
([compatibility](https://openorange.dev/docs/compatibility/)). v1.0.8 depends on
`rivetkit@3.1.2-rc.6` and `@rivet-dev/agentos@0.5.0-rc.5`
([package](https://registry.npmjs.org/open-orange/1.0.8)).

**State migration.** `orange migrate` moves SQLite Durable Objects and D1 from
Cloudflare, not R2, queue messages or Workflow instances
([migration](https://openorange.dev/docs/migrate/)). No import of existing self-host
state or zero-downtime cutover is documented: queued jobs and Reply Workflows would
have to drain first.

## Next steps

Only if portability beyond Compose becomes a goal, and after OpenOrange ships without
pre-release dependencies:

1. Run one throwaway spike with a configuration overlay and no source changes:
   `orange dev` with the API, automation, state and app configurations against local
   PostgreSQL and an S3-compatible store.
2. Pass it only if both database roles connect with TLS and tenant isolation holds,
   a presigned upload completes, an OAuth selection survives a restart, a publish job
   retries into its dead-letter queue, and one Reply Workflow completes.
3. Then prototype the media job through the processor shim, a multi-Worker arm64
   image, and upgrade-in-place.

## Implications for the self-host runtime

Input to [issue 147](https://github.com/meltiplyorg/meltiply/issues/147), whose ADR
owns the decision. OpenOrange fails its no-pre-release criterion and adds services.

| Candidate                       | Pre-release | Coverage and cost                                                                                       |
| ------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------- |
| OpenOrange 1.0.8                | Yes         | Everything above, plus a Rivet engine and bucket in Compose.                                            |
| Miniflare 4.20260730.0 (stable) | No          | Smallest change. Frozen on an older `workerd`; reading state written by Miniflare 5 is Needs Prototype. |
| Miniflare 5 (alpha or beta)     | Yes         | No migration. Needs the ADR exception, with a stable Miniflare 5 release as exit condition.             |
| Plain `workerd` 1.20261201.1    | No          | Current runtime, but Meltiply needs experimental services or its own replacements.                      |

- **Stable Miniflare.** [4.20260730.0](https://registry.npmjs.org/miniflare/4.20260730.0)
  is the `latest` tag; 5.x has only pre-releases, which stable
  [Wrangler also depends on](https://registry.npmjs.org/wrangler/4.170.0). The 4.x
  package has the local R2 S3 route, Hyperdrive, Workflows and Durable Object options
  that `server.mjs` uses, in the option shape it already writes, but takes no
  `resourcePersistencePath`. It pins `workerd` 1.20260730.1, so newer runtime
  fixes need a new 4.x release or an untested override. Cloudflare describes Miniflare as a development and testing
  simulator and [not a security boundary](https://developers.cloudflare.com/workers/testing/miniflare/).
- **Plain `workerd`.** [Releases](https://github.com/cloudflare/workerd/releases) are
  stable with amd64 and arm64 images. Its
  [README](https://github.com/cloudflare/workerd/blob/v1.20261201.1/README.md) lists
  Durable Objects as supported; Queues, R2, Workflows, cron and static assets as
  experimental behind `--experimental`; and Hyperdrive, Email Workers and
  `wrangler.json` containers as not supported. Cap'n Proto configuration has
  [Hyperdrive, queue and R2 bindings](https://github.com/cloudflare/workerd/blob/v1.20261201.1/src/workerd/server/workerd.capnp),
  so the existing host process could keep serving queues, cron and mail, with external
  S3 for objects. Workflows and asset routing are the gaps. This is newer than
  OpenOrange's [workerd comparison](https://openorange.dev/vs-workerd/).
- **Durable Object disk storage** is marked experimental in the `workerd` schema,
  which affects Miniflare equally. The ADR should say how it treats that.

Suggested order: spike Miniflare 4 against the existing Compose smoke on both
architectures, including an upgrade from a volume written by the current image. If
persisted state does not carry over, or the frozen `workerd` is unacceptable, record
the Miniflare 5 exception rather than adopt experimental `workerd` services.
