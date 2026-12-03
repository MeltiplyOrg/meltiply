# Self-hosted Worker runtime

## Decision

Self-hosting runs stable Miniflare 4 on a newer stable `workerd` than the one
Miniflare declares. [The runtime manifest](../../scripts/selfhost/package.json)
pins both, and overrides `youch` to replace the pre-release Miniflare asks for.
No pre-release dependency ships in the runtime image, so no exception is recorded.
Only [the runtime adapter](../../scripts/selfhost/runtime.mjs) uses Miniflare.

## Evidence

Runs on GitHub-hosted amd64 and arm64 runners wrote Durable Object storage and an
alarm, an R2 object and a pending multipart upload, and Workflow instances with
one runtime version, then read them with another:

- Miniflare 4 as published reads Miniflare 5 state but
  [rejects the Worker compatibility date](https://github.com/MeltiplyOrg/meltiply/actions/runs/47078674155):
  its `workerd` accepts nothing after 2026-08-06.
- Miniflare 4 on `workerd` 1.20261129.1
  [accepts the date and reads Miniflare 5 state in both directions](https://github.com/MeltiplyOrg/meltiply/actions/runs/47081085471).

Every self-host image check also upgrades and rolls back a volume written by a
published release, then runs the production Compose smoke.

## Alternatives

| Candidate                         | Why not                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Miniflare 5 with an ADR exception | Only pre-releases exist. It remains the fallback if the stable pairing stops working. |
| Miniflare 4 as published          | Forces self-hosted Workers onto an older compatibility date than managed Workers.     |
| Plain `workerd`                   | Queues, R2, Workflows, cron and assets are experimental; Hyperdrive is unsupported.   |
| OpenOrange                        | Depends on pre-releases, adds services and cannot import existing self-host state.    |

The [OpenOrange fit review](https://github.com/MeltiplyOrg/meltiply/pull/235)
supplies the OpenOrange and plain `workerd` findings, from documentation and source
rather than runs. Its advice to try stable Miniflare first was followed; its
objection to a frozen `workerd` is answered by the override.

## Consequences

- Cloudflare does not release or test this pairing. The image checks are the only
  evidence for it, so a `workerd` bump is accepted only when they pass.
- Miniflare's own binding simulators receive no fixes on the 4 line.
- Miniflare 4's Node API is narrower: its fetchers take a URL, not a Node
  `Request`, and an R2 body read through a Node binding proxy cannot be written back
  as a stream. Code running inside `workerd` is unaffected.
- Cloudflare describes Miniflare as a development simulator and not a security
  boundary, and marks `workerd` Durable Object disk storage experimental. Both held
  for the previous runtime too; backups remain required.
- A Workflow instance that is sleeping or waiting to retry when the runtime stops
  stays `running` and does not resume. Every version tried
  [behaves this way](https://github.com/MeltiplyOrg/meltiply/actions/runs/47080980664).

## Revisit when

A Miniflare 5 release without a pre-release label is published: move to it and drop
both overrides. Revisit sooner if a compatibility date or security fix needs a
`workerd` that Miniflare 4 cannot run.
