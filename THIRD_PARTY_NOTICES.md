# Third-party notices

Meltiply's [GNU Affero General Public License](LICENSE.md) covers original Meltiply material, not the third-party works below. Their original licenses and notices continue to apply. Inclusion is not an endorsement by their authors, and no trademark rights are granted.

Keep this index and the relevant files in [`LICENSES`](LICENSES) with redistributed source. Preserve existing copyright headers. When adapting Apache-licensed files, mark the changed files prominently and retain any upstream NOTICE file that accompanies the copied work. This index does not replace notices required inside a distributed application or container.

## Copied development skills

Paths below are relative to `.agents/skills/`. Attribution covers the named directory and its copied references, scripts, and assets; local adaptations do not change the underlying license.

| Local directories                                                           | Upstream                                                        | Terms                                    |
| --------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------- |
| `handoff`, `optimize`, `pr`, `simplify`, `to-tickets`, `writing-for-agents` | [Essential Kit skills](https://github.com/Essential-kit/skills) | [MIT](LICENSES/essential-kit-skills.txt) |

## Copied interface code

- Shared shadcn-derived controls in `frontend/shared` retain the [shadcn/ui MIT license](LICENSES/shadcn-ui.txt).
- The vendored EvilCharts Recharts bar-chart components in `frontend/app/src/components/evilcharts` are copied from the [EvilCharts registry](https://evilcharts.com/docs) (`recharts-bar-chart` and its `recharts-chart`, `recharts-tooltip`, `recharts-legend`, `recharts-brush`, and `recharts-background` dependencies), fetched 2026-10-19. Import paths, Next.js client directives, and local lint scoping were adjusted for this app. MIT, Copyright (c) 2026 Gurbinder; [LICENSES/evilcharts.txt](LICENSES/evilcharts.txt).
- Lucide-derived icon geometry, including shared animated icons, retains the [Lucide ISC and applicable Feather MIT notices](LICENSES/lucide.txt). The copied license includes the upstream list of Feather-derived icons.
- The shared physics-based toast surface, store, and styles in `frontend/shared` adapt [sileo](https://github.com/hiaaryan/sileo), `sileo@0.1.6`. The package declares MIT but publishes no standalone license file; [LICENSES/sileo.txt](LICENSES/sileo.txt) reproduces the declared MIT terms and records the upstream author metadata.
- Generated production notice bundles live at [frontend/app/public/third-party-notices.txt](frontend/app/public/third-party-notices.txt) and [frontend/public/public/third-party-notices.txt](frontend/public/public/third-party-notices.txt). Each reproduces the [GNU Affero General Public License](LICENSE.md) first, then covers the installed production dependency graph and the copied interface code above; regenerate them with `bun run notices` after a dependency change.
- Platform marks in `frontend/app/public/icons/platforms` are copied unmodified from [theSVG](https://thesvg.org), release `thesvg@3.4.0`. The [asset inventory](frontend/app/public/icons/platforms/provenance.json) records each source URL, SHA-256, upstream-declared license, and brand-guideline link. Fourteen platforms are declared [CC0-1.0](LICENSES/CC0-1.0.txt); LinkedIn is declared MIT, with the [catalog's MIT notice](LICENSES/thesvg.txt) preserved. Threads and TikTok use the supplied light/dark variants; X and Medium use CSS inversion on dark surfaces. No SVG geometry is changed.
- These are catalog license declarations, not independent rights-holder clearance. [theSVG's licensing guide](https://github.com/glincker/thesvg/blob/thesvg%403.4.0/LICENSING.md) distinguishes file licenses from trademark rights and does not audit every brand policy. Marks identify connected platforms only, not endorsement; observe the linked brand rules. Other service artwork, avatar photographs, channel illustrations, and historical asset copies are not cleared by this inventory.
- The warm workspace palette, compact layout, and component styling adapt [Gr8r Studio](https://github.com/gr8rstudio/gr8r-studio), revision `904205c626918ee96054eb35495c394a60c0c601`. The repository owner obtained Gr8r Studio's written permission to reuse its source and assets for this redesign and to sublicense the adapted material under this project's GNU Affero General Public License, so redistributors receive it under the same terms as the rest of Meltiply. The reference repository publishes no general license; this records task-specific authorization rather than asserting a permissive upstream grant. Meltiply retains its own logo, product data, and domain workflows.
- Self-hosted Geist and Geist Mono fonts in `frontend/shared/fonts` are Copyright 2024 The Geist Project Authors and retain the [SIL Open Font License 1.1](LICENSES/geist.txt). Their asset provenance is recorded in [the font manifest](frontend/shared/fonts/provenance.json); both public bundles include `fonts-license.txt`.

## Installed dependencies and development tools

`bun run security:supply-chain` checks runtime and workspace development dependencies and emits a CycloneDX inventory. A license allowlist is a review policy, not a replacement for its licenses, attribution, source obligations, or conditions.

The following installed packages have incomplete or indirect manifest metadata. Their corrections are pinned to the exact package/version, declared metadata, and SHA-256 of the actual installed license text in [`scripts/ci/allowed-licenses.json`](scripts/ci/allowed-licenses.json):

| Package                                      | Version | Preserved terms                                                                                                    |
| -------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `khroma`                                     | 2.1.0   | [MIT](LICENSES/khroma.txt)                                                                                         |
| `zod-to-ts`                                  | 1.2.0   | [MIT](LICENSES/zod-to-ts.txt)                                                                                      |
| `parse-cache-control`                        | 1.0.1   | [BSD-3-Clause](LICENSES/parse-cache-control.txt)                                                                   |
| `@react-grab/cli`                            | 0.2.0   | [MIT](LICENSES/react-grab-cli.txt)                                                                                 |
| `react-doctor`, `oxlint-plugin-react-doctor` | 0.9.14  | [Modified MIT](LICENSES/react-doctor-0.9.14.txt), identified as `LicenseRef-React-Doctor` rather than standard MIT |

Additional preserved attribution:

- `argparse` 2.0.1: [Python license history and copyright notices](LICENSES/python-argparse.txt).
- `@csstools/color-helpers` 6.1.1 and `@csstools/css-syntax-patches-for-csstree` 1.1.8: [MIT No Attribution](LICENSES/csstools-mit-zero.txt).
- `spdx-exceptions` 2.5.0: SPDX exception identifiers, used unchanged. Copyright © 2010–2015 Linux Foundation and its Contributors. Licensed under [CC-BY-3.0](LICENSES/CC-BY-3.0.txt); all other rights expressly reserved. This attribution is retained from the package's README; see the [upstream package](https://github.com/kemitchell/spdx-exceptions.json).
- Native `libvips` platform packages are LGPL-3.0-or-later. The canonical [LGPL-3.0-or-later](LICENSES/LGPL-3.0-or-later.txt) and [GPL-3.0-or-later](LICENSES/GPL-3.0-or-later.txt) texts are preserved for notice bundles; distributing a self-hosted or processor image still requires the corresponding source, patches, and relinking/install information.

The gate permits `(MPL-2.0 OR Apache-2.0)` through the Apache alternative. It does not discard conjunctions or silently approve unknown terms.

`bun run notices` regenerates the browser and public-site notice bundles from the installed production graph. The generator embeds each package's shipped license files, falls back to canonical LGPL/GPL text for native `libvips`, and preserves the copied-interface notices above. It deliberately includes some build-time or platform-specific packages that may not appear in the final bundle; over-inclusion is safer than a missing notice.

### Restricted tools are development-only

- `agentation` **3.0.2**: preserve its [shipped PolyForm Shield-named terms](LICENSES/agentation.txt). Use is approved only as a development annotation tool for Meltiply, not to offer a competing annotation product or service. The shipped text, not a similarly named standard license, is the review basis.
- `react-doctor` and `oxlint-plugin-react-doctor` **0.9.14**: preserve their [modified MIT terms](LICENSES/react-doctor-0.9.14.txt). Do not use their software/source/derivatives as training or evaluation data or in model/AI-system training or improvement pipelines without written permission. Do not sell a hosted analyzer substantially derived from them without permission. The copied skill retains the same upstream terms.

These are exact-version development approvals, not general license approvals. Moving either tool into the production dependency graph fails the gate. A version or license-text change requires a new review.

## Distribution boundaries

See the [licensing and publication guide](docs/licensing.md) before publishing Git history, compiled web assets, dependency bundles, native binaries, or container images. This notice index does not certify those artifacts or establish ownership of past contributions.
