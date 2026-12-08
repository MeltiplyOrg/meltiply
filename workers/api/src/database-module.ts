import type { EffectTransactionClient, Pool } from "@meltiply/database";
import type { DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";

import type * as DatabaseModuleNamespace from "./database";
import type { Database, DatabaseBinding } from "./bindings";

type DatabaseModule = typeof DatabaseModuleNamespace;

// pg cannot evaluate at module load inside workerd unit-test isolates without a database binding.
function loadDatabaseModule(): Promise<DatabaseModule> {
  return import("./database");
}

export async function lazySystemPoolFor(database: DatabaseBinding): Promise<Pool> {
  const { systemPoolFor } = await loadDatabaseModule();
  return systemPoolFor(database);
}

export async function lazyAuthenticatedPoolFor(database: DatabaseBinding): Promise<Pool> {
  const { authenticatedPoolFor } = await loadDatabaseModule();
  return authenticatedPoolFor(database);
}

export function lazyWithSystemTransactionEffect<A, E, R>(
  operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DatabaseError, R | Database> {
  return Effect.flatMap(Effect.promise(loadDatabaseModule), ({ withSystemTransactionEffect }) =>
    withSystemTransactionEffect(operation),
  );
}
