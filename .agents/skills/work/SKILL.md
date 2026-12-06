---
name: work
description: "End-to-end verified delivery: run poteto-mode to implement, verify thoroughly against the real artifact (~70% effort), simplify and optimize without breaking behavior, and babysit a PR with full evidence until CI is green."
argument-hint: "<task, bug, or feature goal>"
disable-model-invocation: true
---

# Work

Deliver one complete, verified, simplified, optimized, CI-green pull request. Spend roughly 70% of total effort and tokens on verification and proof against the real artifact. Never declare a phase complete until its completion bar is satisfied with observed output.

## 1. Frame and implement with `poteto-mode`

1. Read [`../poteto-mode/SKILL.md`](../poteto-mode/SKILL.md) in full and adopt its playbook, subagent, and principle rules for the entire run.
2. Restate the user's goal and the smallest clean change that satisfies it. Match the task to the right `poteto-mode` playbook (`../poteto-mode/playbooks/<name>.md`) and load its steps into the checklist.
3. For bugs, produce a failing reproduction first (`../principle-fix-root-causes/SKILL.md`, `../principle-sequence-verifiable-units/SKILL.md`).
4. Implement the change cleanly: strict types, domain naming, no speculative abstractions, no comments beyond allowed contracts/directives, and no unrelated edits.

Done: the intended behavior is implemented on a focused feature branch (never `master`/`main`) with clean types and no unrelated diff.

## 2. Verify against the real artifact (~70% effort)

Treat compilation as a baseline, never as proof. Read [`../principle-prove-it-works/SKILL.md`](../principle-prove-it-works/SKILL.md) and prove the work end-to-end:

1. **Automated gates:** Run every repository check covering the changed area (`AGENTS.md`), including unit/integration tests, type-check, lint, dead-code, and dependency checks.
2. **Real-artifact execution:** Drive the real changed surface (runtime, CLI, API, or browser UI) covering happy paths, edge cases, error/recovery states, and any failing-then-passing repro.
3. **Adversarial and blast-radius proof:** Run [`../blast-radius/SKILL.md`](../blast-radius/SKILL.md) to prove the safety invariant beyond the diff, and run [`../interrogate/SKILL.md`](../interrogate/SKILL.md) on non-trivial changes to hunt blind spots with executable repros. Fix every verified defect before continuing.
4. **Capture visual/interactive evidence in `/tmp/`:** For UI or user-facing behavior changes, capture before/after screenshots (`.png`/`.webp`/`.gif`) or recordings (`.mp4`/`.webm`) to `/tmp/` (outside the repository — never commit media to git).

Done: all automated gates pass, real-artifact behavior is proven with observed outputs (and `/tmp/` media for UI/user-facing changes), and zero verified defects remain.

## 3. Simplify and optimize without breaking behavior

1. **Simplify:** Read [`../simplify/SKILL.md`](../simplify/SKILL.md) and execute a full simplification pass over the branch diff (`git diff "$(git merge-base origin/HEAD HEAD)..HEAD"`). Remove needless abstractions, duplication, indirection, and speculative defensive code while preserving every invariant and test.
2. **Optimize:** Read [`../optimize/SKILL.md`](../optimize/SKILL.md) and [`../benchmark-checklist/SKILL.md`](../benchmark-checklist/SKILL.md). Inspect the changed call path for real bottlenecks (redundant I/O, N+1 queries, unnecessary allocations, chatty network calls, unbounded concurrency, render/bundle waste). Measure before and after; keep only optimizations with clear structural or measured wins, and revert anything that adds complexity without proof.
3. **Re-verify completely:** Re-run every automated gate and real-artifact check from Step 2 after simplifying and optimizing. Record every simplification kept, optimization kept (with before/after measurements), and candidate skipped or reverted.

Done: the final diff is simpler and faster (or verified free of hot-path waste), every check from Step 2 passes after the last edit, and no behavior regressed.

## 4. Open and babysit the PR until CI is green

1. Read [`../pr/SKILL.md`](../pr/SKILL.md) and follow it end-to-end.
2. Before pushing, run `../no-comments/SKILL.md` and `../unslop/SKILL.md` over the diff and PR prose, then commit with Conventional Commits and push the branch.
3. Write `/tmp/pr.md` matching `.github/PULL_REQUEST_TEMPLATE.md` and explicitly include:
   - **The work:** goal, what changed and why, and `### Added / removed` diff summary.
   - **Verification evidence:** exact commands and observed outputs, failing-then-passing repros, blast-radius/interrogate outcomes, and before/after `/tmp/` screenshots or recordings embedded via repeatable `gh --attach <path>` flags (never committed to git).
   - **Simplifications & optimizations:** concrete list of what was simplified, what was optimized (with before/after numbers), and what was deliberately left alone or reverted.
   - **Risk and rollback:** Door, Blast Radius, and concrete rollback path.
   - **Tool and model:** exact tool and model identity for the session.
4. Submit/update the PR with native `gh` (`--attach` for `/tmp/` media) and watch CI (`gh pr checks <n> --watch --fail-fast`) until every check is green. If CI fails on code/lint/test/build issues, fix locally, re-verify, push, update the PR evidence, and resume watching. Report external/unresolvable blockers with run links and log excerpts rather than weakening checks.

Done: PR is open with full work, verification evidence (including attached `/tmp/` media where applicable), and simplification/optimization record, zero media is committed to the repo, and all CI checks are green (or external blockers are reported with exact links and logs).
