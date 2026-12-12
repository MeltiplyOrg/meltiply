import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";

import { Client } from "pg";
import { afterAll, expect, it } from "vite-plus/test";

const connectionString = integrationDatabaseUrl(
  process.env.MELTIPLY_DATABASE_TEST_URL,
  "admin",
  process.env.MELTIPLY_DATABASE_TEST_ADMIN_URL,
);
const client = new Client({ connectionString });

interface ForeignKeyRow extends Record<string, unknown> {
  columns: string[];
  constraint: string;
  table: string;
}

interface IndexRow extends Record<string, unknown> {
  first_column: string | null;
  predicate: string | null;
  table: string;
}

function nullableProbeIndex(predicate: string | null, column: string): boolean {
  if (!predicate) return false;
  const normalized = predicate.replaceAll('"', "").replaceAll(/\s+/g, " ").toLowerCase();
  return normalized.includes(`${column.toLowerCase()} is not null`);
}

it("gives every foreign key a leading-column seek index", async () => {
  await client.connect();
  const foreignKeys = await client.query<ForeignKeyRow>(
    `SELECT constraint_name AS constraint, table_name AS table, columns
       FROM (
         SELECT con.conname AS constraint_name, cls.relname AS table_name,
                ARRAY(
                  SELECT att.attname
                  FROM unnest(con.conkey) WITH ORDINALITY AS key(attnum, position)
                  JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = key.attnum
                  ORDER BY key.position
                )::text[] AS columns
         FROM pg_constraint con
         JOIN pg_class cls ON cls.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = cls.relnamespace
         WHERE con.contype = 'f' AND ns.nspname = 'public'
       ) foreign_keys`,
  );
  const indexes = await client.query<IndexRow>(
    `SELECT cls.relname AS table, att.attname AS first_column,
              pg_get_expr(idx.indpred, idx.indrelid) AS predicate
       FROM pg_index idx
       JOIN pg_class cls ON cls.oid = idx.indrelid
       JOIN pg_namespace ns ON ns.oid = cls.relnamespace
       LEFT JOIN pg_attribute att
         ON att.attrelid = idx.indrelid AND att.attnum = idx.indkey[0]
       WHERE ns.nspname = 'public'`,
  );
  const indexesByTable = new Map<string, IndexRow[]>();
  for (const row of indexes.rows) {
    indexesByTable.set(row.table, [...(indexesByTable.get(row.table) ?? []), row]);
  }

  const uncovered = foreignKeys.rows.filter((foreignKey) => {
    const indexesForTable = indexesByTable.get(foreignKey.table) ?? [];
    return !indexesForTable.some((index) => {
      if (!index.first_column || !foreignKey.columns.includes(index.first_column)) return false;
      return index.predicate === null || nullableProbeIndex(index.predicate, index.first_column);
    });
  });

  expect(
    uncovered.map((row) => `${row.table}.${row.columns.join("+")} (${row.constraint})`),
  ).toEqual([]);
});

afterAll(async () => {
  await client.end().catch(() => undefined);
});
