import { Effect } from "effect";
import type { SessionClaims } from "@meltiply/auth";
import {
  createHyperdrivePoolCache,
  withAuthenticatedTransactionEffect,
  withTransactionEffect,
  type EffectTransactionClient,
  type Pool,
} from "@meltiply/database";

import { ActiveOrganizationRequiredError, DatabaseError } from "@meltiply/domain";

import { Database, type DatabaseBinding } from "./bindings";

const resolveAuthenticatedPool = createHyperdrivePoolCache("authenticated");
const resolveSystemPool = createHyperdrivePoolCache("system");

export function authenticatedPoolFor(database: DatabaseBinding): Pool {
  return resolveAuthenticatedPool(database.authenticated, database.pooling);
}

export function systemPoolFor(database: DatabaseBinding): Pool {
  return resolveSystemPool(database.system, database.pooling);
}

export function withTenantTransactionEffect<A, E, R>(
  claims: SessionClaims,
  operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DatabaseError, R | Database> {
  return Effect.flatMap(Database, (database) =>
    withAuthenticatedTransactionEffect(
      authenticatedPoolFor(database),
      {
        ...(claims.organizationId ? { org_id: claims.organizationId } : {}),
        org_role: claims.organizationRole,
        sub: claims.subject,
      },
      operation,
    ),
  ).pipe(
    Effect.catchTag("InvalidRequestError", (err) =>
      Effect.fail(
        new DatabaseError({
          cause: err,
          message:
            typeof err === "object" && err !== null && "message" in err
              ? String((err as { message: unknown }).message)
              : "Invalid database request",
        }),
      ),
    ),
  );
}

export function withSystemTransactionEffect<A, E, R>(
  operation: (client: EffectTransactionClient) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DatabaseError, R | Database> {
  return Effect.flatMap(Database, (database) =>
    withTransactionEffect(systemPoolFor(database), operation),
  );
}

export function activeOrganizationIdEffect(
  client: EffectTransactionClient,
): Effect.Effect<string, ActiveOrganizationRequiredError | DatabaseError> {
  return client.query<{ id: string }>("SELECT public.auth_active_org_id()::text AS id").pipe(
    Effect.flatMap((result) => {
      const id = result.rows[0]?.id;
      if (!id) {
        return Effect.fail(
          new ActiveOrganizationRequiredError({
            message: "The authenticated identity is not an active organization member.",
          }),
        );
      }
      return Effect.succeed(id);
    }),
  );
}

export type { EffectTransactionClient };
