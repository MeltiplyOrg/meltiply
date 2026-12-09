import { Effect } from "effect";
import {
  DatabaseError,
  errorMessage,
  InvalidRequestError,
  isRequestScopedDatabasePool,
} from "@meltiply/domain";
import { Pool, type PoolConfig, type QueryResult } from "pg";

import {
  serializeAuthenticatedClaims,
  statementTimeoutMilliseconds,
  type AuthenticatedClaims,
} from "./tenant-session";

export { serializeAuthenticatedClaims } from "./tenant-session";

export interface Queryable {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

export interface TransactionClient extends Queryable {
  release(destroy?: boolean): void;
}

interface TransactionPool {
  connect(): Promise<TransactionClient>;
}

interface HyperdriveBinding {
  connectionString: string;
}

interface HyperdrivePoolOptions {
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  max?: number;
  maxUses?: number;
}

const defaultPoolOptions: PoolConfig = {
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  max: 10,
};

/** Throws `TypeError` for a blank connection string. */
export function createHyperdrivePool(
  binding: HyperdriveBinding,
  options: HyperdrivePoolOptions = {},
): Pool {
  if (!binding.connectionString.trim()) {
    throw new TypeError("Hyperdrive connectionString is required");
  }
  return new Pool({
    connectionString: binding.connectionString,
    ...defaultPoolOptions,
    ...options,
  });
}

/**
 * Resolver that reuses one pool per isolate and connection string, except in `local` or
 * `DATABASE_POOL_MODE=request` runs, where each call gets a fresh pool whose clients close on
 * release so no socket outlives the request.
 */
export function createHyperdrivePoolCache(
  label: string,
): (
  binding: HyperdriveBinding | undefined,
  env: { readonly DATABASE_POOL_MODE?: string; readonly ENVIRONMENT?: string },
) => Pool {
  let cachedPool: Pool | undefined;
  let cachedConnectionString: string | undefined;

  return (binding, env) => {
    if (!binding) {
      throw new Error(`${label} Hyperdrive binding is unavailable`);
    }
    if (isRequestScopedDatabasePool(env)) {
      return createHyperdrivePool(binding, { maxUses: 1 });
    }
    if (!cachedPool || cachedConnectionString !== binding.connectionString) {
      cachedPool = createHyperdrivePool(binding);
      cachedConnectionString = binding.connectionString;
    }
    return cachedPool;
  };
}

export interface EffectTransactionClient {
  readonly query: <Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ) => Effect.Effect<QueryResult<Row>, DatabaseError>;
}

function databaseCall<A>(fallback: string, run: () => Promise<A>): Effect.Effect<A, DatabaseError> {
  return Effect.tryPromise({
    catch: (cause) => new DatabaseError({ cause, message: errorMessage(cause, fallback) }),
    try: run,
  });
}

function wrapTransactionClient(client: TransactionClient): EffectTransactionClient {
  return {
    query: <Row extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      values?: readonly unknown[],
    ) => databaseCall("Database query failed", () => client.query<Row>(text, values)),
  };
}

function runInTransactionEffect<A, E, R>(
  pool: TransactionPool,
  beginStatement: string,
  operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DatabaseError, R> {
  return Effect.suspend(() => {
    let reusable = true;
    const discard = Effect.sync(() => {
      reusable = false;
    });
    const rollback = (client: TransactionClient) =>
      databaseCall("Failed to roll back database transaction", () => client.query("ROLLBACK")).pipe(
        Effect.catch(() => discard),
        Effect.asVoid,
        Effect.uninterruptible,
      );
    return Effect.acquireUseRelease(
      databaseCall("Failed to acquire database connection", () => pool.connect()),
      (client) =>
        databaseCall("Failed to begin database transaction", () =>
          client.query(beginStatement),
        ).pipe(
          Effect.andThen(() => operation(wrapTransactionClient(client))),
          Effect.onError(() => rollback(client)),
          Effect.tap(() =>
            databaseCall("Failed to commit database transaction", () =>
              client.query("COMMIT"),
            ).pipe(Effect.onError(() => Effect.andThen(rollback(client), discard))),
          ),
        ),
      (client) => Effect.sync(() => client.release(!reusable)),
    );
  });
}

/**
 * Runs `operation` inside BEGIN/COMMIT on one pooled client, rolling back on failure. The client
 * is destroyed instead of reused when the rollback or the commit fails, since its session state is
 * then unknown.
 */
export function withTransactionEffect<A, E, R>(
  pool: TransactionPool,
  operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DatabaseError, R> {
  return runInTransactionEffect(pool, "BEGIN", operation);
}

function authenticatedBeginStatement(serializedClaims: string, timeoutMs: number): string {
  // Wrap the tag name only: a PostgreSQL dollar-quote tag cannot contain `$`,
  // so growing the whole delimiter (`_$meltiply$_`) would not parse.
  let name = "meltiply";
  while (serializedClaims.includes(`$${name}$`)) {
    name = `_${name}_`;
  }
  const tag = `$${name}$`;
  return `BEGIN; SELECT set_config('request.jwt.claims', ${tag}${serializedClaims}${tag}, true), set_config('statement_timeout', '${timeoutMs}', true)`;
}

/**
 * `withTransactionEffect` with `request.jwt.claims` and `statement_timeout` (default 10 s) set
 * transaction-locally so PostgreSQL row-level security sees the tenant. BEGIN and both
 * transaction-local settings travel in one round trip as a single multi-statement simple query;
 * the claims JSON is dollar-quoted with a tag proven absent from the payload, so quotes and
 * backslashes in claim values need no escaping.
 */
export function withAuthenticatedTransactionEffect<A, E, R>(
  pool: TransactionPool,
  claims: AuthenticatedClaims,
  operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
  options?: { readonly statementTimeoutMs?: number },
): Effect.Effect<A, E | DatabaseError | InvalidRequestError, R> {
  let serializedClaims: string;
  try {
    serializedClaims = serializeAuthenticatedClaims(claims);
  } catch (cause) {
    return Effect.fail(
      new InvalidRequestError({ message: errorMessage(cause, "Invalid claims for tenant") }),
    );
  }
  const timeoutMs = statementTimeoutMilliseconds(options?.statementTimeoutMs);
  if (timeoutMs === undefined) {
    return Effect.fail(
      new InvalidRequestError({ message: "statementTimeoutMs must be a positive safe integer" }),
    );
  }
  return runInTransactionEffect(
    pool,
    authenticatedBeginStatement(serializedClaims, timeoutMs),
    operation,
  );
}

export type { Pool };
