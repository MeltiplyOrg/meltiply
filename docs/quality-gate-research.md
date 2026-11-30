# Quality gate research: oxlint rules, anti-slop, and Effect enforcement

External tooling survey for enforcing codebase quality against AI-generated
slop, anti-patterns, and non-idiomatic Effect code. Each claim links its
primary source.

## The oxlint JS plugin foundation

Oxlint loads custom rules as JavaScript plugins through `jsPlugins` in the
config. The [plugin API is compatible with ESLint v9+](https://oxc.rs/docs/guide/usage/linter/js-plugins),
so most ESLint plugins and custom rules written against the ESLint rule API
run unchanged. The API is alpha and outside oxlint's semver guarantees, so
adopters pin oxlint and `@oxlint/plugins` versions together — the same
pairing this repository already gets through vite-plus.

Two type-aware backends exist:

- `oxlint-tsgolint` wraps typescript-go (tsgo). vite-plus up to 1.6 uses it.
- [`tsrs`](https://github.com/oxc-project/tsrs) is the Rust rewrite of the
  TypeScript 7 compiler; from vite-plus 1.7.0 it is the type-aware lint
  backend (`vp lint` starts oxlint with its bundled tsrs).

The backend matters because the strongest Effect enforcement (below) runs as
type-aware rules on top of it.

## Anti-slop oxlint rule packs

### dmmulroy/anti-slop — the reference ruleset

[dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) (~6.5k stars) is
the ruleset that defined the genre: opinionated oxlint rules "rejecting
low-evidence and low-signal TypeScript and JavaScript patterns" — the shapes
coding agents produce that pass tests and lint but erode the type system.
Highlights among its 18 generic rules:

- `no-chained-type-assertions` — nested `as` chains that fabricate evidence
- `no-widen-then-assert` — widening a known value to `unknown`/`any`/`object`
  and asserting it back later
- `no-unknown-parameters` / `no-unknown-returns` / `no-unknown-type-aliases` /
  `no-unsafe-dictionary-type` — `unknown` and open-dictionary contracts
- `no-runtime-typeof` — ad hoc `typeof` narrowing instead of boundary parsing
- `no-module-mocking` — `vi.mock`/`jest.mock` in favor of real dependency seams
- `no-array-filter-map`, `no-reduce-accumulator-copy` — allocation-heavy
  collection pipelines
- `require-safety-comment-for-type-assertion` — every non-const assertion
  needs an invariant justification (`// SAFETY:` by default)
- `require-readable-spacing` — autofixable vertical rhythm

An opt-in `anti-slop-effect` plugin adds five Effect rules:
`no-manual-effect-error-tag`, `no-manual-tag-comparison`,
`no-manual-tagged-construction`, `no-service-constructor-imports`,
`prefer-effect-match`.

Distribution is deliberately **vendored, not versioned**: copy `src/` into
the consumer repo (`tools/oxlint/anti-slop/`), own it, edit it. An
[install skill](https://github.com/dmmulroy/anti-slop#install-with-an-agent-skill)
(`npx skills add dmmulroy/anti-slop`) automates copying and three-way merging
updates while preserving local customizations. The rules are syntactic —
they resolve same-file aliases but deliberately do not infer imported types.
`no-module-mocking` only recognizes `vi` imported from `vitest`, so it misses
this repository's `vite-plus/test` imports.

The README itself now recommends `cloudflare/oxlint-config` (next section)
over anti-slop for most users.

### cloudflare/oxlint-config — the maintained successor

[@cloudflare/oxlint-config](https://github.com/cloudflare/oxlint-config) is
Cloudflare's shared preset, maintained with the Vite team. Per anti-slop's own
README, it "has adopted most of anti-slop's rules"; not among them are
`no-module-mocking`, `no-runtime-typeof`, `no-unknown-parameters`,
`require-safety-comment-for-type-assertion`, the other naming and spacing
rules, and the Effect plugin. It builds on
[@nkzw/oxlint-config](https://github.com/nkzw/oxlint-config), whose `quality/`
plugin carries 12 of the anti-slop-derived rules (assertions, `Reflect.*`,
filter-map chains, reducer copies, conditional empty-object spreads).

It ships as a real npm package consumed through `extends`, with first-class
[vite-plus integration](https://github.com/cloudflare/oxlint-config#vite):

```ts
import cloudflare from "@cloudflare/oxlint-config/vite-plus";

export default defineConfig({
  lint: { extends: [cloudflare], env: cloudflare.env, ignorePatterns: cloudflare.ignorePatterns },
});
```

Notable policy: every enabled rule is an error (warnings are noise);
categories are off by default so oxlint upgrades cannot enable rules by
category membership; `@ts-ignore` banned; `@ts-expect-error` needs a
description; test files relax the unsafe-type rules. It requires oxlint
1.94+/tsrs — i.e. **vite-plus ≥ 1.7.0** — and ships a
[migration skill](https://github.com/cloudflare/oxlint-config/blob/main/skills/migrate-oxlint-config/SKILL.md)
that walks agents through rule-by-rule adoption.

### interfere-inc/landmines — test-honesty rules

[@interfere/landmines](https://github.com/interfere-inc/landmines) targets the
specific ways agents optimize for green checks rather than true ones. The main ones:

- Correctness: `no-conditional-expect` (assertions behind branches that pass
  silently), `no-silent-catch`, `strict-msw`, `no-stale-render-assertion`,
  `no-project-max-workers`, `no-self-container-query`
- Suspicious: `no-test-doubles` (the flagship — module mocks, `vi.fn(impl)`,
  stubbed globals, hand-written fakes all banned in favor of real
  implementations plus MSW), `no-fixed-sleep`, `no-unsignaled-poll`,
  `no-shared-signal`, `no-flake-masking` (retries and raised timeouts),
  `no-parameter-branch`, `no-imported-mutation`, `no-elapsed-time-bound`,
  `no-cold-start-in-test`, `no-cold-import-in-test`,
  `no-styling-class-assertion`, `no-clipboard-read-text`
- Pedantic (ratchets): `max-file-lines`, `max-exports-per-module`,
  `max-files-per-directory`, `no-prefix-cluster` — each accepts an `allow`
  map of current counts that fails in both directions, so debt only shrinks
- Restriction: `no-comments` (only directives, licence headers, and
  `WARNING:`/`SAFETY:` prefixes survive — stricter than this repository's
  invariant, which also keeps package contract docs and vendor constraints),
  `colocated-tests`,
  `test-file-names`, `package-exports`, `no-scripts-directory`

Ships layered configs (`recommended` = correctness + suspicious) and requires
oxlint ≥ 1.81.

### Community distributions of the same lineage

- [timmo001/oxlint-rules](https://github.com/timmo001/oxlint-rules) — npm/JSR
  package wrapping unchanged anti-slop rules plus its own `timmo/*` and
  `timmo-effect/*` rules, including `no-disabled-type-assertion-rules` (bans
  disable comments that switch off assertion rules) and
  `prefer-types-over-assertions`. Ships a `copy` command for vendoring.
- [gingerhendrix/oxlint-rules](https://github.com/gingerhendrix/oxlint-rules) —
  canonical-source repo demonstrating the multi-consumer vendoring workflow:
  byte-identical copies, `VENDORED.json` provenance hashes, and a drift
  checker classifying each consumer copy as same/stale/modified.
- [Rika-Labs/oxlint-standards](https://github.com/Rika-Labs/oxlint-standards) —
  strict preset stacks (`strict`, `strict-full`) composing all oxlint builtin
  categories at error with opt-in packs for Effect service hygiene,
  observability (span naming), Drizzle, and Next, plus
  `no-placeholder-tests`/`no-mock-only-tests` custom rules.
- [subframe7536/oxlint-plugin](https://github.com/subframe7536/oxlint-plugin),
  [third774/oxlint-plugin-go-internal](https://github.com/third774/oxlint-plugin-go-internal),
  [epicweb-dev/epicflare](https://github.com/epicweb-dev/epicflare/blob/main/docs/agents/oxlint-js-plugins.md) —
  smaller examples of repo-owned plugin patterns; epicflare documents the
  local-plugin layout for Cloudflare Worker repos specifically.

## Effect gates

### Effect-TS/tsgo — the comprehensive one

[@effect/tsgo](https://github.com/Effect-TS/tsgo) wraps tsrs, typescript-go,
oxlint, and vite-plus with the Effect Language Service. It is the single
richest Effect gate that exists: **155 rules, every one enforceable through
oxlint** as `effecttsgo/*` type-aware rules, in addition to editor
diagnostics and quickfixes. Categories include:

- Correctness: [`floating-effect`](https://github.com/Effect-TS/tsgo/blob/main/docs/rules/floating-effect.md)
  (Effect values neither yielded nor assigned), `floating-effect-in-vitest`,
  `run-effect-inside-effect`, `return-effect-in-gen`, `yield-in-call-argument`,
  `unsafe-effect-type-assertion`, `leaking-requirements`,
  `any-unknown-in-error-context`, `strict-effect-provide`
- Control flow: `try-catch-in-effect-gen`, `effect-try-without-catch`,
  `async-function`, `lazy-promise-in-effect-sync`, `promise-all-in-effect`
- Error model: `catch-all-tag-dispatch-to-catch-tag`,
  `catch-conditional-refail-to-catch-if`, `unknown-in-effect-catch`,
  `extends-native-error`, `prefer-schema-tagged-error`
- Idiom simplifications with autofixes: `flat-map-to-map`, `flat-map-to-tap`,
  `unnecessary-pipe-chain`, `unnecessary-effect-gen`, `effect-do-notation`,
  `match-effect-to-match`, dozens more refactors
- Ambient-state discipline: `global-console`, `global-fetch`, `global-date`,
  `global-random`, `global-timers`, `process-env` — each in plain and
  `-in-effect` variants, pushing effects through services
- Schema: `schema-class-missing-brand`, `prefer-schema-over-json`,
  `type-union-to-schema-union`, `schema-sync-in-effect`
- Services/layers: `service-not-as-class`, `generic-effect-services`,
  `scope-in-layer-effect`, `missing-concurrency-option`

Two integration modes: `effect-tsgo patch` rewrites the installed
oxlint/tsrs/typescript in `node_modules`, or the `effect-tsgo` CLI runs
patched builds directly as drop-in replacements — including
**`effect-tsgo vp check` / `effect-tsgo vp lint` for vite-plus**. Version
support is a moving window: `@effect/tsgo` 0.74.x supports oxlint 1.93–1.95
and the tsrs builds vite-plus ≥ 1.7.0 ships. It targets Effect v4 (with v3
support in most rules).

### oxlint-plugin-effect (cevr) — doctrine without type information

[cevr/effect-oxlint](https://github.com/cevr/effect-oxlint) (`oxlint-plugin-effect`)
is a strict, deliberately non-type-aware plugin for Effect ≥ 4.1 that bans
the imperative escape hatches entirely: `noAs`, `noAsyncFunction`,
`noTryCatch`, `noThrowStatement`, `noNewPromise`, `noNullish`,
`noModuleMocks`, `noTestLifecycleHooks` (scopes instead),
`noModuleLevelMutableState` (Layer-owned `Ref` instead), `noInlineProvide`,
`noUnboundedConcurrency`, `noUnboundedRetry`, `noSilentCatchAll`,
`requireForceKillAfter` (child processes), plus tagged-error idiom rules
(`preferCatchTag`, `preferMatchTagsExhaustive`, `preferSchemaTaggedUnion`).
It explicitly defers semantic correctness to Effect tsgo — the two are
complementary layers.

### shekohex/oxc-effect — full-stack Effect v4 rules with a CLI

[@shekohex/oxc-effect](https://github.com/shekohex/oxc-effect-linting-rules)
ports a former Biome/Grit ruleset to oxlint for Effect v4 only, enforcing
"flat composition, explicit sequencing, readable control flow, and code
shapes that are easier to remediate mechanically". Ships presets (`full`,
`core`, `web`, `ts-type`), per-rule `ignoredPathFragments`, a zero-setup CLI
(`npx @shekohex/oxc-effect check src/`), and — unusually — a packaged
**remediation guide** (`docs/linting.md`) printed when linting fails, written
for the coding agent that tripped the rule.

### effect-oxlint (mpsuesser) — write rules in Effect itself

[mpsuesser/effect-oxlint](https://github.com/mpsuesser/effect-oxlint) is a
rule-authoring framework: wrap `@oxlint/plugins` in Effect v4 idioms —
`Rule.define` as an Effect generator, Schema-decoded rule options, composable
visitor combinators, `Option`-returning AST matchers, `@effect/vitest`
testing helpers. Relevant if this repository's hand-rolled plugin style
(`lint/codebase-plugin.mjs`) ever outgrows plain functions.

### eslint-plugin (Effect-TS) — legacy

[Effect-TS/eslint-plugin](https://github.com/Effect-TS/eslint-plugin) is the
older official ESLint ruleset; the ecosystem energy has moved to tsgo/oxlint,
and there is no reason to introduce ESLint alongside oxlint for it.

## AI-slop gates beyond linting rules

These scan for slop heuristics rather than type-system evidence. All are
complements to — not replacements for — the oxlint layer.

### Deterministic scanners

- [scanaislop/aislop](https://github.com/scanaislop/aislop) — CLI scoring
  code 0–100 across 50+ rules and 12 languages: narrative comments, swallowed
  exceptions, hidden fallbacks, `as any`, hallucinated imports, duplicated
  helpers, dead code, TODO stubs, oversized functions. No LLM at runtime,
  sub-second, CI gate mode (`aislop ci`), per-edit agent hooks
  (`aislop hook install`), auto-fix mode. The most production-shaped of the
  scanners.
- [JordanGunn/agent-slop-lint](https://github.com/JordanGunn/agent-slop-lint) —
  Python; 25 rules applying cited software metrics (McCabe, cognitive
  complexity, Halstead volume, Chidamber–Kemerer, clone detection, identifier
  stutter) at thresholds tuned for agent-speed output, plus git-churn
  hotspots. Language-agnostic via regex/tree-sitter-lite parsing.
- [Numeracode/slopgate](https://github.com/Numeracode/slopgate) — Go binary
  scanning the git diff only, millisecond-fast, pre-commit shaped. 162 rules
  (panic-stub tests, leftover debug prints, commented-out safety nets, weak
  auth checks, unsafe SQL construction) with block/warn/info severities and
  `.slopgate.toml` config. Language-aware regex for most languages plus
  deeper AST checks for Go.
- [ai-slop-detector](https://pypi.org/project/ai-slop-detector/) — PyPI
  package, evidence-based static analysis with context-aware validation.

### LLM-in-the-loop gates

- [The-Swarm-Corporation/slop-detector](https://github.com/The-Swarm-Corporation/slop-detector) —
  GitHub Actions workflow where a Gemini agent scores every push 0.0–1.0 and
  **auto-reverts** commits over threshold. Aggressive; the scoring is
  non-deterministic by construction.
- [agent-sh/deslop](https://github.com/agent-sh/deslop) — the interesting
  evolution: its authors measured that current models no longer leave the
  "old slop" (TODOs, debug prints, empty catches — 6 of 2,912 reviewed
  defects) and rebuilt the tool around what agents actually leave now:
  **stale text** — docs and comments naming things the change deleted, counts
  updated in one copy and not others, broken heading links, tests that cannot
  fail, PR bodies claiming "docs-only" over code changes, rules silently
  dropped when instruction files are rewritten. Git-diff-based detection
  costs nothing on clean changes; a small model confirms each candidate.
  Notable overlap with this repository's own `docs-links` checker and
  comment-discipline rules.

## Architecture and anti-pattern enforcement

For boundary policy beyond what repo-owned oxlint plugins express:

- [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) —
  dependency-graph validation with forbidden/allowed rules over module paths
  (circular deps, layer violations, orphan detection), CI-friendly.
- [eslint-plugin-boundaries](https://github.com/javierbrea/eslint-plugin-boundaries) —
  element-type classification with who-may-depend-on-whom policies; ESLint
  plugin, so it also runs through oxlint's plugin API in principle.
- [ast-grep](https://ast-grep.github.io/guide/project/lint-rule.html) —
  structural YAML rules (`pattern`, `has`, `inside` combinators) with
  autofix, multi-language, cheap to write for one-off migration bans
  ("no new callers of X") that oxlint plugins would over-engineer.
- [knip](https://github.com/webpro-nl/knip) — dead files/exports/dependencies;
  already in use here (`lint:dead`).
