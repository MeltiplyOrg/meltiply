import { errorMessage } from "@meltiply/domain";
import { Effect } from "effect";
import type { Hono } from "hono";

import { CoreApiError } from "./api-errors";
import { resolveOperatorDistribution } from "./contract/operator";
import { registerMutation } from "./contract/register";
import type { ApiWorkerEnvironment } from "./bindings";
import type { OperatorReconciliationService } from "./operator-resolution";

export interface OperatorRouteDependencies {
  operatorReconciliationService?: OperatorReconciliationService;
}

function lazyOperatorReconciliationService(): OperatorReconciliationService {
  const load = (): Effect.Effect<OperatorReconciliationService, CoreApiError> =>
    Effect.tryPromise({
      catch: (cause) =>
        cause instanceof CoreApiError
          ? cause
          : new CoreApiError(
              500,
              "internal_error",
              errorMessage(cause, "The reconciliation service could not be loaded."),
            ),
      try: async () =>
        (await import("./operator-reconciliation")).createOperatorReconciliationService(),
    });

  return {
    resolveDistribution(...arguments_) {
      return Effect.flatMap(load(), (service) => service.resolveDistribution(...arguments_));
    },
  };
}

export function registerOperatorRoutes(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: OperatorRouteDependencies = {},
): void {
  const service = dependencies.operatorReconciliationService ?? lazyOperatorReconciliationService();

  registerMutation(app, resolveOperatorDistribution, (c, { body, idempotencyKey, params }) =>
    Effect.map(
      service.resolveDistribution(
        c.env,
        c.get("operator"),
        params.id,
        body,
        idempotencyKey,
        c.get("requestId"),
      ),
      (result) => ({
        replayed: result.replayed,
        value: {
          audit_id: result.auditId,
          distribution_id: result.distributionId,
          status: result.status,
        },
      }),
    ),
  );
}
