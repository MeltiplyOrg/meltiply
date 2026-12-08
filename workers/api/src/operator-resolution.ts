import type { AccessClaims } from "@meltiply/auth";
import type { Effect } from "effect";
import type { DatabaseError } from "@meltiply/domain";

import type { CoreApiError } from "./api-errors";
import type { ApiWorkerEnv } from "./env";
import type { Database } from "./bindings";

export const OPERATOR_RESOLUTIONS = ["cancelled", "delivered", "failed", "published"] as const;

export type OperatorDistributionResolution = (typeof OPERATOR_RESOLUTIONS)[number];

export function isOperatorDistributionResolution(
  value: unknown,
): value is OperatorDistributionResolution {
  return OPERATOR_RESOLUTIONS.some((resolution) => resolution === value);
}

export interface OperatorResolutionInput {
  failureCode: string | null;
  providerPostId: string | null;
  providerUrl: string | null;
  reason: string;
  resolution: OperatorDistributionResolution;
  retryable: boolean;
}

interface OperatorResolutionResult {
  auditId: string;
  distributionId: string;
  replayed: boolean;
  status: OperatorDistributionResolution;
}

export interface OperatorReconciliationService {
  resolveDistribution(
    env: ApiWorkerEnv,
    actor: AccessClaims,
    distributionId: string,
    input: OperatorResolutionInput,
    idempotencyKey: string,
    requestId: string,
  ): Effect.Effect<OperatorResolutionResult, CoreApiError | DatabaseError, Database>;
}
