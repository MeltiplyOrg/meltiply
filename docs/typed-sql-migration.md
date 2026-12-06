# Typed SQL migration pattern

This note accompanies [ADR 0002](adr/0002-typed-sql-with-kysely.md) and records how data paths move from handwritten `client.query` strings to compile-only Kysely.

## Pattern

1. Put query construction in a sibling `*-sql.ts` module. Build with the generated `DB` schema through `typedSql`; do not instantiate a Kysely driver.
2. Execute every query with `executeTypedQuery(client, query)` inside the existing `EffectTransactionClient` transaction. Tenant claims, RLS, and transaction boundaries are unchanged.
3. Infer ordinary selected and returned columns from the generated schema. Delete handwritten row interfaces that only restated those columns.
4. Keep domain narrowing at the boundary. Generated types do not encode `CHECK` constraints, so validate platform and JSON payload shapes before constructing domain rows.
5. Preserve concurrency operators exactly: row locks and lock targets, conflict keys and conflict `WHERE` clauses, visibility timestamps, idempotency keys, attempt counters, and conditional `CASE` writes.
6. Prefer Kysely expressions for dynamic SQL. A raw `sql` fragment is acceptable only for PostgreSQL-specific operators or JSON aggregation that Kysely cannot express; annotate the fragment result narrowly and keep the rest of the statement schema-checked.
7. Test behavior at two levels: transaction fakes assert the concurrency contract without depending on Kysely's capitalization or parameter ordering, and PostgreSQL integration coverage proves the compiled statements against the real database.

## Migrated in the distribution batch

`workers/automation/src/distribution-sql.ts` and `workers/automation/src/distribution-outcome-sql.ts` now own the compile-only distribution write path:

- locked distribution claim and media composition;
- rate-limit parking and terminal missing-media failure writes;
- provider operation publish/cancel/reconcile intent insertion and media holds;
- ambiguous intent and attempt counter writes;
- publish, cancel, and reconciliation outcome writes;
- latest frozen publication snapshot lookup.

`workers/automation/src/job-lease.ts` uses compile-only Kysely for idempotent lease claim, finish, and release writes. The lease conflict update keeps its recoverability predicate after `DO UPDATE SET`, preserving PostgreSQL's visibility-timeout semantics.

The distribution media JSON composition remains a narrow raw SQL scalar fragment inside the otherwise typed claim query because the query depends on PostgreSQL `jsonb_agg`, `jsonb_build_object`, array ordering, and `FILTER` behavior. Its result is annotated as the media JSON contract; all table and outer-column references around it remain generated-schema checked.

## Remaining handwritten SQL paths

Follow-up batches should migrate these paths rather than expanding raw SQL in the distribution batch:

- `workers/automation/src/distribution.ts`: rate-limit budget freshness reads and budget upserts.
- `workers/automation/src/due-work.ts`: due outbox/provider-sync scan claim and release CTEs.
- `workers/automation/src/repositories/outbox-repository.ts`: outbox claim, publish settlement, and failure/dead-letter settlement CTEs.
- `workers/automation/src/asset-processing.ts` and `workers/automation/src/assets.ts`: asset object, rendition, write-hold, retention, and multipart lifecycle queries.
- `workers/automation/src/replies.ts` and reply reconciliation support: reply selection, outcome, container, and cadence writes.
- `workers/automation/src/provider-sync.ts`, `provider-credentials.ts`, `usage-reporting.ts`, `notifications.ts`, `object-cleanup.ts`, `outbox-commands.ts`, and `publish-batch.ts`: remaining worker-specific read/write statements.
- API and package repositories that still assert handwritten row shapes instead of inferring generated columns.

Each migration should keep the same transaction client, preserve SQL concurrency semantics exactly, and add or update behavior coverage before deleting the handwritten row mapping.
