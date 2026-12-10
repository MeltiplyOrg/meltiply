# Distribution state machine: model-check coverage record

Sync commit: `5b1d032e6eb7f026951beb1a503371d79332fd90` (base of the change
that added the check). Move this commit forward only after re-running the
check below against the new code and confirming the model still describes
it. When any covered file changes, re-run first; the exhaustive
`Record<DistributionStatus, Phase>` in the test also fails to compile if
the contract enum gains a status.

## What is checked, in plain words

1. **Finished rows cannot move again, with two scoped exceptions.**
   Published rows have no outgoing transitions except a broadcast-read
   self-rewrite (the modeled graph does not cover broadcast end on an
   already published row; see Not covered); delivered rows can only
   advance to published (a broadcast read/end confirming a post id);
   failed rows can only retry back to queued. Cancelled rows have no automation exit: the only way
   out is a user reschedule of a never-attempted cancelled row (no
   provider operation, hence no publish intent can exist), which arms a
   fresh outbox event through the same guards. Harm prevented: a
   cancelled or published post silently changing state later, or
   automation resurrecting cancelled work.
2. **Every state can finish.** From every status there is a path to a
   settled state, and stale `processing` rows always have the exit to
   `needs_reconciliation`. Harm prevented: rows stuck forever mid-publish.
3. **Cancel race is bounded and documented.** A `cancel_requested` row can
   still settle as `published`, but only through a published provider
   outcome (the provider really posted it). It can never automatically
   re-enter the work queue, and neither can a `cancelled` row: the only
   exit from `cancelled` is the user reschedule in claim 1. Harm
   prevented: cancel quietly resurrecting work.
4. **One distribution is published at most once per outbox event**, across
   redeliveries, crashes between provider call and outcome write, and
   lease expiry. A rescheduled never-attempted row starts a fresh event
   with no intent, which is the same start state this machine proves.
   Harm prevented: duplicate public posts.

## How it is checked

`workers/automation/test/distribution-state-machine.node.test.ts` encodes
the transition tables as data transcribed from the SQL/Effect code below,
then exhaustively searches (BFS, deduplicated states) for violations:

- Lifecycle graph: all paths from every status to every other status.
- Publish machine: deliveries bounded to 3, search depth bounded to 12
  steps, one distribution and one outbox event, lease expiry and the
  stale sweep as nondeterministic steps, crash points before the provider
  call, after it, and after the outcome write.

Mutation proof (the checker can fail): with the prepare guards removed
(intent + status, lease still on) the search finds a duplicate-publish
path; with each single guard removed it still proves no duplicate
(defense in depth, pinned by tests). A source-sync test also fails if an
anchored guard fragment disappears from the real code, forcing a model
re-check. Anchors cover: the outcome-SQL allowed-status arrays, the
lease claim conflict clause (failed, or processing + expired lease) and
its fallback select, the prepare status guard and intent-ambiguous
call, the due-work topic/transition CASEs, the unavailable-media and
intent-ambiguous SQL guards, and in `workers/api` the broadcast
delivered-to-published guard, the user-reschedule cancelled inclusion
and never-attempted selection, the operator-reconciliation status guard
and resolution list, and the cancel/retry writes. Anchors are
exact-string drift guards, not behaviour coverage: they force a
re-check when a fragment is rewritten, but unanchored paths (broadcast
`completeEnd`, whose precondition is the live-broadcast caller check
rather than a SQL status guard, and rate-limit parking) are not
covered by them.

## Source map (model element -> code)

| Model element                                | Code                                                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status enum + phases                         | `packages/contracts/openapi.yaml` `DistributionStatus`; `workers/api/src/distribution-service.ts` `distributionPhase`, cancel/retry writes                                |
| Publish outcome edges                        | `workers/automation/src/distribution-outcome-sql.ts` `updatePublishDistributionOutcome`                                                                                   |
| Reconciliation outcome edges                 | `updateReconciliationDistributionOutcome` (same file)                                                                                                                     |
| Cancel outcome edges                         | `updateCancelDistributionOutcome` (same file)                                                                                                                             |
| Due sweep + topic choice                     | `workers/automation/src/due-work.ts` `distributionDueWork`                                                                                                                |
| Prepare guards (lease, lock, status, intent) | `workers/automation/src/distribution.ts` `prepare`; `job-lease.ts` `claimJobLease`; `distribution-sql.ts` `markDistributionAttempt`, `markDistributionOutcomeAmbiguous`   |
| Broadcast delivered → published              | `workers/api/src/repositories/broadcast-repository.ts` `markPublishedFromRead`; `workers/api/src/broadcast-service.ts` read/end                                           |
| User reschedule cancelled → scheduled/queued | `workers/api/src/post-service.ts` `reschedulePendingDistributionsEffect` + actionable selection; `workers/api/src/distribution-service.ts` `providerOwnedDistributionSql` |
| Operator reconciliation → cancelled          | `workers/api/src/operator-reconciliation.ts` status guard; `workers/api/src/operator-resolution.ts` `OPERATOR_RESOLUTIONS`                                                |
| Unavailable media / intent-ambiguous prepare | `workers/automation/src/distribution.ts` `prepare` branches; `distribution-sql.ts` `failUnavailableDistributionMedia`, `markDistributionOutcomeAmbiguous`                 |

## Rerun

```sh
bun run --cwd workers/automation test test/distribution-state-machine.node.test.ts
```

## Not covered

- Real SQL execution and transaction isolation. Parallel deliveries of
  the same event are sequentialized in the model; that is sound only
  because real prepare takes a `FOR UPDATE` row lock plus the unique
  intent key, making the status guard, intent insert, and processing
  mark atomic with respect to other prepares. Broadcast `completeEnd`
  writes `published`/`delivered` with no SQL status guard, relying on
  the live-broadcast caller precondition; it is modeled only for the
  delivered source, so the graph does not exclude a caller-side misuse
  rewriting a published row.
- Provider-side idempotency (`queue:{event_id}` keys): modeled only as
  "provider call happened", not whether a platform deduplicates it.
- Multi-distribution ordering, rate-limit parking, queue visibility
  timing, and attempt-count caps (attempt limits live outside the status
  graph; the failed to queued retry loop is therefore modeled as
  repeatable, with settled reachability checked as graph reachability,
  not inevitability).
- Cancel-after-published at the provider (a real platform post cannot be
  unpublished by a status change; that is product behavior, not modeled).
