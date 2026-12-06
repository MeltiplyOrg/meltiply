import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generate, Logger, PostgresDialect } from "kysely-codegen";

import { LOCAL_ADMIN_URL } from "../lib/integration-database.ts";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outFile = join(repositoryRoot, "packages/database/src/generated/schema.ts");

export async function schemaTypes({ connectionString, verify }) {
  const dialect = new PostgresDialect();
  const db = await dialect.introspector.connect({ connectionString, dialect });
  try {
    await generate({
      db,
      dialect,
      excludePattern: "public.schema_migrations",
      includePattern: "public.*",
      logger: new Logger("error"),
      outFile,
      verify,
    });
  } catch (cause) {
    if (!verify) throw cause;
    throw new Error("Schema types are stale; run `bun run db:types` and commit the result.", {
      cause,
    });
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await schemaTypes({
    connectionString: process.env.MELTIPLY_DATABASE_TEST_ADMIN_URL ?? LOCAL_ADMIN_URL,
    verify: process.argv.includes("--check"),
  });
}
