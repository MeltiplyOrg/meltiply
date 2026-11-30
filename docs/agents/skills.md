# Agent skills

`.agents/skills/` holds the skills agents load in this repository. Most are
vendored from their upstream projects; a subset is synchronized from the
[Essential Kit skills pack](https://github.com/Essential-kit/skills).

## Pack-managed skills

These skills are installed from `Essential-kit/skills` at the ref pinned in
[`scripts/skills/sync.mjs`](../../scripts/skills/sync.mjs):

- `code-review`
- `codebase-design`
- `diagnosing-bugs`
- `domain-modeling`
- `grill-with-docs`
- `grilling`
- `handoff`
- `implement`
- `implement-spec`
- `improve-codebase-architecture`
- `research`
- `tdd`
- `to-spec`
- `to-tickets`
- `writing-for-agents`

Run these from the repository root:

```bash
bun run skills:sync   # install or update the pinned pack
bun run skills:check  # verify committed skills against the pinned pack
```

The sync installs for the OpenCode agent into `.agents/skills/`, so the existing
`.claude/skills` and `.kiro/skills` symlinks see the same files. It then reapplies
this repository's domain-document names: the pack reads `GLOSSARY.md`,
`GLOSSARY-MAP.md`, and `GLOSSARY-FORMAT.md`, while this repository keeps
`CONTEXT.md`, `CONTEXT-MAP.md`, and `CONTEXT-FORMAT.md`.

The sync also reapplies explicit cache review to `code-review`'s Optimization
prompt and checklist: inspect existing caches and opportunities to avoid reads
closer to the user. Review isolation, freshness/invalidation, lifecycle and
concurrency races, failure recovery, bounded memory, batching, and runtime
ownership. Require origin-work and end-to-end latency evidence before claiming
savings; report inspected paths or explain why caching is not applicable.
This adaptation is owned by `applyCacheReviewGuidance` in the sync script;
regenerate the managed guidance with `skills:sync` so `skills:check` stays reproducible.

## Repository-owned skills

`pr` and `release` are not pack-managed. Keep them out of `managedSkills`:

- `pr` follows the [completion gate](../../AGENTS.md#completion-gate) and
  [PR template](../../.github/PULL_REQUEST_TEMPLATE.md).
- `release` covers preflight, verification, publication, and post-release checks
  across self-hosted, contract, and managed targets.

The remaining skills under `.agents/skills/` are vendored from their upstreams
and are not changed by the sync. See
[third-party notices](../../THIRD_PARTY_NOTICES.md).

## Updating the pack

1. Change `packRef` in [`scripts/skills/sync.mjs`](../../scripts/skills/sync.mjs)
   to the new commit in `Essential-kit/skills`.
2. Run `bun run skills:sync`.
3. Review the skill diff; upstream may add, rename, or remove skills.
4. Run `bun run skills:check`.

When the pack adds a skill, add it to `managedSkills` and to the list above. If
the pack changes its domain-document names, update `contextNames` in the sync
script and the vocabulary here.
