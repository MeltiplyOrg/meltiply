# Typed SQL with Kysely, compiled and run on node-postgres

## Decision

Typed queries are built with Kysely over types that `kysely-codegen` generates from the migrated
database. Kysely only compiles: `@meltiply/database/typed-sql` has no driver and sends the
statement and parameters through the transaction's existing `EffectTransactionClient`.

Migrations stay the source of schema truth. `bun run db:types` regenerates the types from a
migrated database, and `bun run test:integration` fails when they are stale.

## Evidence

Measured against Kysely 0.29.5 and `@effect/sql-pg` 4.1.7.

| Concern              | Kysely as a compiler                                                                                              | `@effect/sql-pg`                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Column and parameter | Checked against the generated schema                                                                              | The caller asserts the row type; parameters are `any`                                  |
| Hyperdrive           | Execution stays on node-postgres, a [supported driver][drivers]                                                   | Implements the wire protocol itself; not among the [supported drivers][drivers]        |
| RLS claims           | Same transaction, same `set_config` claims, same pool lifecycle                                                   | Transactions and pooling move to its own client, so claim propagation must be rebuilt  |
| Effect integration   | One adapter that keeps `DatabaseError` and its `cause`                                                            | Native, with its own `SqlError` that every database error mapping would have to adopt  |
| API Worker bundle    | +1.5 KiB (+0.5 KiB gzip) on 5710 KiB, because Better Auth already ships Kysely; keep both on one resolved version | About +170 KiB minified (+56 KiB gzip) over Effect core, alongside `pg` until all move |
| Maturity             | Pre-1.0, but already a production dependency through Better Auth                                                  | Every module is marked `@stability unstable`                                           |

[drivers]: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/

## Migration inventory

The batch migration pattern and remaining handwritten SQL inventory are maintained in
[docs/typed-sql-migration.md](../typed-sql-migration.md).

## Consequences

- A schema change needs a migration and regenerated types in the same change.
- Generated types cover columns, nullability, and defaults. They do not narrow `CHECK`
  constraints, so domain values such as the Brand Profile color are still validated when mapped.
- SQL function names are not checked, and statements built with Kysely's raw `sql` tag are only
  as typed as their annotation.
- Handwritten and typed queries can share one transaction, so data paths move one at a time.
