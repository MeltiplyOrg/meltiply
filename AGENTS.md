# Meltiply

State: `developing` — prefer clean cutovers; omit compatibility shims and deprecated wrappers.

## Invariants not enforced by lint

- Ask the user before editing OpenAPI specs in `packages/contracts`.
- Queue delivery is at least once: keep consumers idempotent, never blind-retry ambiguous provider writes (reconcile instead), and never retry mutations automatically.
- Keep comments out of source except license headers, tool directives, exported `packages/*` contract docs, and external/platform constraints.
- Fix lint, type, and dead-code findings directly; never weaken rules or baselines.
- Conventional Commits (<72 chars, imperative, no period). Never push directly to `master`/`main`.

## Verification

Codebase quality is the top priority: deliver the best result achievable, not the first one that works. Spend ~70% of effort on verification: prove behavior against the real artifact (failing-then-passing repros, edge cases, adversarial checks via `/poteto-mode`, `/interrogate`, and `/blast-radius`) rather than stopping at compilation. Capture UI/behavior screenshots or recordings to `/tmp/` and embed them in PRs with `gh --attach` (never commit media to the repo).

- Backend: `bun run check:fast && bun run --filter './packages/*' --filter './workers/*' test`
- Frontend: `bun run --filter frontend-app check`
- Lint rules: `bun run lint && node --test lint/*.test.mjs`

## Improve the project while working on it

Every task has two outputs: the change, and the guardrail that keeps its mistakes from coming back. When you make, find, or are corrected on a mistake with a mechanical signature, add the lint rule or structural test in `lint/` that catches it, show it failing on the mistake and passing after the fix, and land it with the work. This file holds only what no lint can express.
