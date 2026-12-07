# 0005: Alchemy-built Workers on the self-hosted runtime

## Status

Accepted

## Context

Issue `#216` built one async-handler Worker and one Effect-native Worker with Alchemy `2.0.0-beta.88`'s real Rolldown `WorkerBundle` pipeline and ran both on self-hosted Miniflare `5.20261129.0-beta` (`workerd`, compatibility date `2026-11-29`, flag `nodejs_compat`). The automated probe is [the self-host spike test](../../scripts/selfhost/alchemy-spike.test.mjs). It uses local R2, queue delivery, SQLite Durable Objects, Workflows, and PostgreSQL `18.7-alpine` bound on loopback (`127.0.0.1` ephemeral port) behind a Hyperdrive-shaped connection-string binding. Its ephemeral PostgreSQL container and Miniflare temp directory are cleaned up on exit and on `SIGINT`/`SIGTERM`.

Measured artifacts:

| Bundle        | JavaScript modules |                                                        Entry bytes / SHA-256 |        Source-map bytes |
| ------------- | ------------------ | ---------------------------------------------------------------------------: | ----------------------: |
| async handler | 1                  |  97,271 / `a23a56e70fef52e8d3bee92e1fd9ae73616b996a93e687f28125fb6077bc64a7` |                 310,583 |
| Effect-native | 6                  | 657,620 / `4bb9ac46f1d56a6ec41dc4c3aacb81d2282df6c82dc5545395a43c24a37a764b` | 9,137,382 across 5 maps |

The Effect-native artifact's non-entry JavaScript chunks total 145,801 bytes: `rolldown-runtime-*.js`, shared Effect chunks, and Node builtin compatibility chunks.

Measured runtime results:

| Probe                                                       | Async-handler bundle                     | Effect-native bundle                                |
| ----------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------- |
| HTTP `/probe`                                               | 200                                      | 200                                                 |
| R2 put/get                                                  | pass                                     | pass                                                |
| Queue send/consumer write                                   | pass                                     | pass                                                |
| Durable Object write/read                                   | pass through the raw `workerd` RPC class | pass through Alchemy's Effect Durable Object bridge |
| Workflow create/step completion                             | pass                                     | pass through Alchemy's Effect Workflow bridge       |
| PostgreSQL `select 1` through the Hyperdrive-shaped binding | pass, `probe=1`                          | pass, `probe=1`                                     |

The first implementation failed before these passes. A bare default Effect program cannot yield `RuntimeContext`: the runtime context is created by the Worker construct, so that form fails with `Service not found: RuntimeContext`. The corrected entrypoint uses Alchemy's `Worker<T>()(...)` class composition. In the Effect HTTP handler, `HttpServerRequest.url` is relative and must be parsed with a base URL. Miniflare's `modules: true` plus only `scriptPath` does not load sibling chunks and fails startup with `Module not found`; the runtime must pass every emitted `.js` file as an explicit ES module, entry first, with `modulesRoot` covering the artifact directory.

## Decision

For `#223`-`#226`, keep worker behavior in shared application modules and expose it through thin entrypoints. Cloudflare production entrypoints use Alchemy Effect-native Workers where the Effect migration is complete. Self-host entrypoints compose the same application behavior behind narrow adapters rather than subclassing production default exports.

The `#232` self-host builder must consume Alchemy bundle artifacts directly:

1. Invoke Alchemy's Rolldown `WorkerBundle` with the Worker compatibility date and `nodejs_compat`.
2. Preserve all emitted chunks, not only the entry file.
3. Feed Miniflare explicit ES module definitions for every chunk, entry first, with `modulesRoot` at the artifact directory.
4. Keep `scripts/selfhost/runtime.mjs` responsible for local bindings and operational seams, not for transforming Alchemy's JavaScript.

Shared pure Effect programs and Layers are the reusable unit. Production entrypoints provide Cloudflare-native implementations of binding services; self-host adapters provide local implementations of the same narrow service contracts. This avoids copying application logic while allowing genuinely different operational seams:

- `OAuthStateCoordinator` remains wire-compatible as a raw Durable Object RPC class. An Effect migration must preserve the exported class name, binding name, method names, argument order, and return payloads, or every consumer must move in the same change.
- The self-host automation adapter keeps the SQLite queue broker and explicit POST delivery seam. It invokes queue and scheduled programs as application operations instead of relying on `AutomationEntrypoint` subclass construction or an external cron daemon.
- `MediaProcessorContainer` remains a non-Docker HTTP client adapter.
- The API adapter keeps HS256 `verifyAccessToken` as a self-host implementation of an `AccessVerifier`-style seam; production uses Cloudflare Access.

## Unsupported or constrained capabilities

The measured local binding set has no unsupported result: R2, queues, SQLite Durable Objects, Workflows, and PostgreSQL-over-TCP all pass on the pinned self-host runtime. The supported boundary is narrower than managed Cloudflare:

- Managed Hyperdrive is absent. Self-hosting has only a shaped connection-string/TCP binding; it does not provide Cloudflare's managed pooling, caching, credential rotation, or control plane.
- `workerd` is not a production scheduler. Scheduled Worker events still need the self-host composition's explicit invocation path rather than Cloudflare's managed cron control plane.
- Workflow durability inherits the self-host recovery limitation recorded in ADR 0003: an instance that stopped while sleeping between step retries must be re-armed at startup.
- Plain `workerd` without Miniflare does not provide the local binding control plane used here; ADR 0003 records Hyperdrive as unsupported there and queues, R2, Workflows, cron, and assets as experimental.
- Miniflare remains a development simulator rather than a security boundary, and `workerd` Durable Object disk storage remains experimental; backups remain required.

## Verification

`node --test scripts/selfhost/alchemy-spike.test.mjs` builds both bundles through Alchemy, starts Miniflare 5 and PostgreSQL `18.7-alpine` on a loopback ephemeral port, and asserts every measured pass in the table. Reproducible bundle measurements are emitted to the gitignored `dist/alchemy-spike/manifest.json`.
