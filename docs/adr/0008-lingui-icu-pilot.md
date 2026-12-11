# Lingui ICU pilot for bulk-action copy

## Context

The app translates through a custom English-as-key system: `t("Delete {count} posts?")` looks the
English string up in per-locale JSON and substitutes `{placeholders}` with a regex. Messages cannot
express plurals, selects, or verb agreement per language, so count-bearing copy is either
ungrammatical for some counts ("Delete 1 posts?") or hacked with forms like French
`{count} sélectionné(s)`. Issue #175 asks for one surface translated through [Lingui](https://lingui.dev)
with ICU MessageFormat, the existing Shipi18n workflow (generation, placeholder validation, locks,
pseudo-localization) running on the pilot catalogs, rich-text interpolation and locale fallback
unchanged, and an ADR deciding go/no-go with measured bundle and runtime cost.

## Pilot surface and shape

The pilot surface is bulk-action copy on the Posts and Channels pages, the one area that already
needs plurals, a select (single/partial/all outcome), nested plurals, verb agreement, and a React
node (the animated count in the selection bar):

- `bulk.selected` — plural with rich `<count>` tag rendered as `RollingCount`.
- `posts.bulkDelete.confirm` / `channels.bulkDisconnect.confirm` — plural confirm titles.
- `posts.bulkDelete.result` / `channels.bulkDisconnect.result` — `select` on outcome with nested
  plurals, reproducing the exact previous English strings.
- `posts.bulkDelete.remaining` / `channels.bulkDisconnect.remaining` — plural with verb agreement
  ("1 post … remains" / "2 posts … remain").

Pilot catalogs are a new Shipi18n namespace, `locales/<code>/pilot.json` (message id → ICU string),
in all eight locales. Shipi18n discovers namespaces by directory listing, so `i18n:check`,
`i18n:generate`, and `i18n:lock` cover the pilot with no pipeline changes: the check passes at 100%
coverage, generation's brace placeholder validation catches dropped nested arguments (`{count}`,
`{succeeded}`, `{total}` — pinned by tests in `scripts/i18n/`), and the pilot translations are
locked in `scripts/i18n/locks.json`. The eight superseded `ui.json` keys are deleted from every
locale. Lingui runs from `@lingui/core` + `@lingui/react` + `@lingui/message-utils` (runtime
compiler for the pilot), bridged from the existing `I18nProvider` language by
[`lingui-pilot.tsx`](../../frontend/app/src/lib/lingui-pilot.tsx): the active locale activates the
matching pilot catalog (lazy per locale), a missing id falls back to the English source message,
pseudo-localization applies after formatting exactly as in `translate()`, and string call sites use
`usePilotT()` while the selection bar uses Lingui `Trans` with a `RollingCount` element. No other
surface changes.

English-visible deltas are grammatical fixes only, at count 1 confirm titles ("Delete 1 post?",
"Disconnect 1 channel?") and remaining-selected descriptions ("1 post … remains selected."). Every
other English string is byte-identical to before, including "1 selected" and
"1 of 3 channels disconnected" (asserted by the existing Channels tests).

## Evidence

### Bundle (production build, whole-app JS)

Measured with `bun run --filter frontend-app build:production` on this host, sequentially, base
`7e5c2057` vs the pilot head; per-file gzip (level 9), JS assets only.

|                       | Raw                | Gzip               |
| --------------------- | ------------------ | ------------------ |
| Before (118 JS files) | 2,896,876 B        | 939,338 B          |
| After (125 JS files)  | 2,933,273 B        | 951,793 B          |
| Delta                 | +36,397 B (+1.26%) | +12,455 B (+1.33%) |

The delta is almost entirely one-time runtime cost, not per-surface cost: the Lingui core, React
binding, and runtime message compiler land in the shared chunk used by the Posts/Channels routes
(`platform-filter-select`, +10,725 B gzip vs base), and each non-English pilot catalog is a lazy
chunk of about 0.4 kB gzip loaded only when that locale is active. The entry chunk is unchanged.

### Runtime (formatter micro-benchmark, Node, this host)

Median of 5 rounds × 20,000 formats, Spanish catalogs, warmed caches. This measures formatter CPU
only, not browser paint.

| Message                                     | Current system               | Lingui (runtime-compiled)  |
| ------------------------------------------- | ---------------------------- | -------------------------- |
| Selected count (plural)                     | 13.0 ms / 20k (~0.7 µs each) | 276 ms / 20k (~14 µs each) |
| Bulk-delete result (select + nested plural) | 19.8 ms / 20k (~1 µs each)   | 616 ms / 20k (~31 µs each) |

At pilot scale this is under a millisecond per bulk-action render. The runtime compiler is the
expensive path; precompiled catalogs (compiled message functions, no compiler in the bundle) are
expected to cut both the per-message cost and part of the 10.7 kB chunk, and are batch 1 below.

### Workflow checks

- `bun run i18n:check` passes at 100% coverage in all seven target locales, pilot namespace included.
- `lingui-pilot.test.tsx` renders all seven messages in all eight locales (plural branch at 1 and
  3, select branches), rich `RollingCount` interpolation, missing-id fallback to the English
  source, pseudo-localization, and a live language switch; source constants are pinned to
  `en/pilot.json` so the two cannot drift.
- `scripts/i18n` tests prove Shipi18n check and generation on ICU catalogs, including drift
  aborts when a nested placeholder is dropped.
- Existing Channels/Posts suites assert the unchanged English strings and pass.

Not measured: browser timings (cold sign-in, warm Posts, composer typing) and long-task time.
Those run in hosted CI (`frontend-performance` budgets on the exact head); no local browser numbers
are claimed.

## Decision

**Go, conditionally.** ICU plurals/selects render grammatically in every supported locale on a real
surface, the Shipi18n workflow (check, generation validation, locks, pseudo-localization) works on
Lingui catalogs unchanged, and the measured cost is a one-time ~12.5 kB gzip (+1.33% of app JS) plus
per-message CPU that is negligible at current message counts. The condition is precompiled catalogs
before the runtime grows: the runtime compiler paid in this pilot should not be carried into a
full migration.

## Migration plan (expand–contract batches)

1. **Precompile.** Replace the runtime message compiler with compiled pilot catalogs (Lingui CLI
   compile or equivalent codegen from `pilot.json`), re-measure bundle and formatter cost, and keep
   the drift guard (compiled output tested against the JSON source). Drop `@lingui/message-utils`
   if nothing else imports it.
2. **Expand by surface.** Migrate one surface per batch (selection counts elsewhere, composer
   validation counts, publish/destination summaries, toasts already shaped as outcome selects),
   each with its own `pilot.json`-style namespace or a merged Lingui catalog, lock entries, and
   100% Shipi18n coverage before merge.
3. **Contract the old keys.** Delete each migrated message from `ui.json` in the same batch (as
   this pilot does), until `translate()`/`Trans` in `i18n.tsx` have no call sites left; then remove
   the English-as-key catalogs and the brace-grammar check in favor of Shipi18n's ICU format.
4. **Per-batch gates.** `bun run --filter frontend-app check` green, bundle delta recorded per
   batch (catalog-only growth expected after batch 1), and browser budgets in hosted CI.

## Risks and limits

- Brace-grammar Shipi18n validation understands ICU argument names (proven by the drift tests) but
  not plural-category completeness; the pilot test asserts every locale carries all `Intl`
  plural categories for its messages. Switching the check to `--format icu` is part of batch 3.
- Plural category `many` (es/pt-BR/fr/it) is included with the `other` wording; it only fires at
  exact-million counts with unformatted numbers, where `other` wording is correct.
- The runtime compiler formats tags as literal text through the string API; rich tags are only
  valid through `Trans` with `components`. The pilot test asserts the `<count>` tag survives in
  every locale catalog.
- Translations are agent-drafted and locked; they still need human review before merge, as with
  any generated catalog change.
