# 0006: TanStack Redact evaluation — rejected

## Status

Rejected (2026-12, issue `#139`). No Redact code is kept; the evaluation seam was one Vite plugin line and has been reverted in this change.

## Context

Issue `#139` asks for an evidence-driven evaluation of TanStack Redact (`@tanstack/redact`, tested at `0.3.1`) as the frontend React runtime: a bundler-level alias swap with zero Redact-specific application code, measured on bundle bytes, the Playwright performance budgets (cold sign-in, warm posts, composer open/typing), long-task time, and the full check suite. Rejection with measurements is an explicitly valid outcome. This ADR is a prerequisite for `#176`, which needs the runtime decision settled first.

The frontend today is React `19.2.4` on Vite (vite-plus/rolldown) with `@vitejs/plugin-react`, `@tanstack/router-plugin`, and `@cloudflare/vite-plugin` `1.70.2`, serving a client-only SPA through a Worker. There is no React Compiler in the build (no `babel-plugin-react-compiler` anywhere under `frontend/`).

## Measurements

### Bundle bytes (production build, same config ± the `redact()` plugin)

Totals are the sum over `dist/client/assets/*.js`, gzip level 9, 118 files in both builds.

|                       | React 19.2.4 | Redact 0.3.1 | Delta            |
| --------------------- | -----------: | -----------: | ---------------- |
| Entry chunk (`index`) |    75,063 gz |    37,951 gz | −37,112 (−49.4%) |
| All client JS         |   940,908 gz |   898,468 gz | −42,440 (−4.5%)  |
| All client JS (raw)   |    2,896,876 |    2,712,946 | −183,930 (−6.3%) |

The entry saving is real, but at app level it is diluted: recharts, motion, the UI SDK, and application code dominate the 940 KB gzip total, so the whole-app first-load saving is about 4.5%, not the ~70% headline from Redact's minimal Vite fixture.

### Re-render behavior (jsdom probes, direct package entrypoints)

Two probes run under React 19.2.4 and Redact 0.3.1 with identical component code:

1. **Cached element whose effect publishes to its parent** (a `useMemo` element; the child's effect increments parent state). React renders the child once and settles (parent renders twice). Redact re-enters the child on every parent render and exceeds 500 renders without settling. This is the mechanism reported upstream in TanStack/redact#75 (re-renders costing ~2× React CPU in production sites) and #120 (the same shape as an infinite loop, reproduced here on `0.3.1`). Upstream PR #133 fixing #75/#120 merged on 2026-11-11, after `0.3.1` was published on 2026-11-04, and is in no release yet (the latest release remains `0.3.1`), so this measurement stands for the latest release. It matters here because provider components (`I18nProvider`, `WorkspaceProvider`, the auth provider) hold state above a `children` element: React bails out of an unchanged subtree, Redact walks back into it.
2. **Typing-shaped updates** (50 parent text-state updates; a memoized sibling element). React renders the sibling 0 additional times; Redact renders it on all 50 updates. Elapsed time on this tiny jsdom tree favored Redact (19 ms vs 38 ms), so no latency claim is made from it — the render counts are the exact, scale-dependent signal, and composer/provider subtrees are far larger than the probe's.

### Test-suite compatibility

The full frontend check cannot run on Redact with the current test stack. Vitest loads `@testing-library/react`, which resolves the real `react-dom/client` outside the bundler alias pipeline, while transformed app code resolves `react` to Redact. Every render test then fails with mixed-runtime dispatcher errors (`Hooks can only be called inside a function component`, from Redact's `useState` called under React DOM's renderer). Reproduced on 5 sampled files (57 tests) under three configurations: the `redact()` Vite plugin in the Vitest config, manual `resolve.alias` mapping for `react`/`react-dom`/JSX runtimes/`scheduler`, and upstream-style dist aliases with dependency inlining and a cleared module cache. The same files pass on React (spot-checked 18/18 after reverting the seam). Adopting Redact would require replacing the test harness, which breaks the issue's one-revertible-seam premise.

### Build compatibility

The production build succeeds with `redact()` added after `react()`, including with `@cloudflare/vite-plugin` `1.70.2` in the pipeline (Redact's peer range pins `1.65.0`; the plain Vite entry built correctly regardless, so this is friction, not a blocker). Browser behavior of the deep consumer stack (TanStack Query/Router, motion, recharts, lenis, `@ui-sdk/react`) was not verified end-to-end on a seeded stack; only the build graph and the probes above are evidence.

### React Compiler question

Not applicable today: the compiler is not in the build. Upstream aliases `react/compiler-runtime` but states that not every compiler output pattern has been validated, and the investigation in TanStack/redact#75 reports the compiler amplifying the re-render regression (compiler-cached JSX is exactly the element-identity bailout Redact lacks). If the compiler is adopted later, it must be re-verified against whichever runtime is live then.

## Decision

Reject Redact for now. The measured benefit (−4.5% total client JS gzip) does not offset a reproducible correctness failure on a common React pattern, a re-render-cost regression in the composer/provider shapes this app uses, and a test stack that cannot execute on the runtime at all.

Revisit when all of the following hold upstream: a release containing the element-identity bailout fix (TanStack/redact#133, fixing #75/#120, merged 2026-11-11 but unreleased) is published and the probes are re-run against it, a supported Vitest + Testing Library consumer setup exists, and this evaluation is re-run with the Playwright journey budgets (cold sign-in, warm posts, composer typing, long tasks) on a seeded stack. Until then `#176` proceeds on React 19.

## Acceptance criteria (issue #139)

- Full `frontend-app check` on Redact: **not met** — the suite cannot execute on Redact (above); the rejection documents exactly what fails.
- Performance numbers before/after: **partially met** — bundle bytes and re-render counts recorded above; Playwright journey budgets (cold sign-in, warm posts, composer typing latency, long-task time) were not run on a seeded stack in this evaluation and are not claimed.
- One reversible seam, no Redact-specific app code: **met** — the entire integration was one plugin line plus the dependency; reverting it is this change.
- Compiler compatibility answered: **met** — not in the build; unproven upstream if adopted later (above).
- Decision recorded: **met** — this ADR.

## Verification

- `vp build --mode production` on React (baseline) and with `redact()` added: both succeed; asset totals measured as above.
- Scoped Vitest runs under Redact (5 files, 57 tests) fail with the mixed-runtime dispatcher error under all three configs; the same files pass after reverting the seam (spot-checked 18/18).
- jsdom probes for the cached-element and typing shapes quoted above, run against both runtimes' package entrypoints.
- Not checked: Playwright performance journeys and accessibility suites under Redact, a seeded-stack browser pass over motion/recharts/lenis/`@ui-sdk/react`, and mobile viewports.
