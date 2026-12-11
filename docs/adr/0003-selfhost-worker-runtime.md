# Self-hosted Worker runtime

## Decision

Self-hosting stays on the Miniflare 5 pre-release that
[the runtime manifest](../../scripts/selfhost/package.json) pins, hosting the same
`workerd` compatibility date as managed Workers. Only
[the runtime adapter](../../scripts/selfhost/runtime.mjs) uses Miniflare.

## Exception

Two pre-releases ship in the runtime image: `miniflare`, and the `youch` build it
depends on. No stable Miniflare 5 exists. The exception ends when a Miniflare 5
release without a pre-release label is published. Move to it and remove this
section once the production Compose smoke passes.

## Why not stable Miniflare 4

Stable Miniflare 4 was tried first, on its own `workerd` and on the newer one:

- As published it reads Miniflare 5 state but
  [rejects the Worker compatibility date](https://github.com/MeltiplyOrg/meltiply/actions/runs/47078674155).
- On `workerd` 1.20261129.1 it
  [reads and writes the same state](https://github.com/MeltiplyOrg/meltiply/actions/runs/47081085471),
  a pairing Cloudflare does not publish, but it is not a drop-in host. Its fetchers
  reject a Node `Request`, an R2 body read through its Node binding proxy
  [cannot be written back](https://github.com/MeltiplyOrg/meltiply/actions/runs/47083509614),
  and in the [production Compose smoke](https://github.com/MeltiplyOrg/meltiply/actions/runs/47088345139)
  the runtime process exited on an HTTP client assertion (amd64) and a script
  analysis Miniflare 5 does not perform failed a check (arm64).

## Other candidates

| Candidate       | Why not                                                                             |
| --------------- | ----------------------------------------------------------------------------------- |
| Plain `workerd` | Queues, R2, Workflows, cron and assets are experimental; Hyperdrive is unsupported. |
| OpenOrange      | Depends on pre-releases, adds services and cannot import existing self-host state.  |

These two findings come from the
[OpenOrange fit review](https://github.com/MeltiplyOrg/meltiply/pull/235), which
read documentation and source rather than running either. Its advice, to try stable
Miniflare and otherwise record this exception, was followed.

## Consequences

- Every self-host image check starts the current images on empty volumes and
  exercises restart and restore with those images. Development volumes do not
  need to work across image tags.
- Cloudflare describes Miniflare as a development simulator and not a security
  boundary, and marks `workerd` Durable Object disk storage experimental. Backups
  remain required.
- The runtime never re-runs a Workflow instance whose process stopped while the
  instance slept between step retries. [The server](../../scripts/selfhost/workflow-recovery.mjs)
  re-arms every recent reply and asset instance once at startup, when no instance
  can be mid-execution, by pausing and resuming it; instance identity derives
  from the outbox event that created it. An instance the runtime had never
  started stays queued and waits for reply reconciliation or the stuck-asset
  re-arm instead.
