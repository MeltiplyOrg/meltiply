# Agent-context ablation

**Decision: C.** The full and domain-only bundles failed the pre-registered +2-point median threshold. Root instructions fell from 9,122 to 113 bytes; the 89 tracked skill entry points and eight agent/developer guides were removed. The human-facing product, design, glossary, ADR, deployment, public and legal records are still available on demand, not rooted in the agent prompt. Impeccable's active CI detector was moved out of skill discovery.

| Condition                          | Scores (/10) | Median | First-request input tokens | Tool calls, median | Wall time, median |
| ---------------------------------- | ------------ | -----: | -------------------------: | -----------------: | ----------------: |
| A · original root + skill pointers | 10, 10, 10   |     10 |                      7,927 |                 30 |           131.3 s |
| B · domain-only                    | 10, 10, 10   |     10 |                      2,973 |                 32 |           109.3 s |
| C · minimal root                   | 10, 10, 10   |     10 |                      2,918 |                 29 |           102.6 s |

Tokens are provider-reported first-request input, including cached tokens; they are not billed cost or total conversation tokens. A spent 5,009 extra first-request tokens (+172% over C), gave all three agents useful pointers to the canonical UI wrapper, and elicited more document reads; it did not improve measured output. B cost 55 extra tokens with no measured benefit. Timing is descriptive: run order was randomized, runs overlapped, and the sandbox's read-only dependency mounts complicated candidate-side test commands. One C attempt hit the 240s timeout after repeated Vite cache permission failures and was replaced in a fresh sandbox; even treating the excluded timeout as zero leaves C's median at 10.

## Protocol and evidence

- [Pre-registration](protocol.json), SHA-256 `f800e2b6d402f0c6887c500a1299271ca38cf76dcff83d7f2970a8b9875623ad`. This is a replay of #209 on `fb8e649`, with the shared fix removed and a held-out explicit `aria-labelledby` precedence case. The pre-fix control failed the explicit-label and changing-checklist cases; the original checked-in solution failed the both-attributes case.
- Each attempt used `codex-json/gpt-6.2-sol` at low effort, a fresh session and a separate Bubblewrap filesystem. Clean, unrelated Git commits had a common executable tree, identical task and harness configuration, no remote, and differed only in the scoped text. Public user docs, legal notices, and installed package documentation were common. No other condition's checkout or source history was mounted. The harness discovered real repo instructions; A loaded 30 skill pointers, not 89 complete skill bodies.
- The objective grade ran trusted Vitest/jsdom probes against each candidate implementation, not the candidate's assertions. The held-out fixture is the `held-out.patch.gz` delta over the original `popup-family.test.tsx`; it covers both naming attributes independently and together, neither attribute, checklist label stability, and keyboard focus/return. The original seven-test popup suite was executed separately. These are built/rendered component observations, not a deployed browser release test.
- `codex-json/gpt-6.1` judged only the anonymized frontend diff and rendered DOM observations in fresh, tool-free sessions. The grader saw no condition labels, commit/branch metadata, transcripts, final messages, or probe scores. `blinded/` contains the exact diff inputs, gzip-compressed. [Scorecard](scorecard.json) records the probe bits, rendered attributes, judge decisions, and transcript/diff digests.

## Exposure and enforcement

No cross-condition instruction exposure was found. The audit compared system sections, Linux file-open events and tool results. Git's first index refresh opened the corpus for stat/hash verification in A; those file opens were not document reads into the model. After separating startup discovery and this initial bulk operation, A never consulted **84 of 89 skill entry points**. The five whose contents surfaced were `diagnosing-bugs`, `frontend-design`, `react-doctor`, `systematic-debugging` and `ui-sdk`. The [scorecard](scorecard.json) lists every never-consulted path and separates later opens from content returned by tools. B's tool results surfaced only the design and state records, in one replicate; none surfaced in C. Read events are not evidence of attention or causation.

- [Inventory](inventory.tsv) gives each tracked candidate's Git blob bytes, including link payloads and the skill tree's non-prose assets. No tracked Cursor rules were present. [Claim map](claim-map.tsv) groups related claims by source and disposition. The upstream bundle was rejected as a bundle; its individual reference claims were not validated sentence by sentence.
- CI now runs the documentation-discipline check even for docs-only changes. The PR migration check compares against the target branch's lock, so editing a migration and regenerating its checksum no longer bypasses immutability.
- The shared dropdown regression test now asserts name-by-role precedence and checks that selecting an item changes the trigger name without changing the open menu name. The shared wrapper, not a caller workaround, owns the behavior.

This experiment covers one frontend repair and one model. It does not establish that release, backend or design tasks would score the same. The cutoff chose the automatic-context bundle, not the archival value of each document.
