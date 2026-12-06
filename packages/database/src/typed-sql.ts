import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Compilable,
  type Selectable,
} from "kysely";

import type { DB } from "./generated/schema";
import type { EffectTransactionClient } from "./index";

export type { Compilable };

/** A row as node-postgres returns it, typed from the migrated schema. */
export type TableRow<Table extends keyof DB> = Selectable<DB[Table]>;

/**
 * Compile-only query builder over the generated schema. It holds no connection: run its queries
 * with {@link executeTypedQuery} so they join the caller's transaction.
 */
export const typedSql = new Kysely<DB>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

export function executeTypedQuery<Row>(
  client: EffectTransactionClient,
  query: Compilable<Row>,
): Effect.Effect<Row[], DatabaseError> {
  return Effect.suspend(() => {
    const { parameters, sql } = query.compile();
    return client
      .query<Pick<Row, keyof Row>>(sql, parameters)
      .pipe(Effect.map((result): Row[] => result.rows));
  });
}
