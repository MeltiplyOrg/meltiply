import type {
  OAuthSelectionCandidate,
  OAuthSelectionInit,
  OAuthStateCoordinatorStub,
  OAuthStateRecord,
} from "@meltiply/contracts";

import { CoreApiError } from "./api-errors";

export interface OAuthStatePromiseStub
  extends Rpc.DurableObjectBranded, OAuthStateCoordinatorStub {}

export type OAuthStateNamespace = DurableObjectNamespace<OAuthStatePromiseStub>;

export function oauthStateStub(
  namespace: OAuthStateNamespace | undefined,
  routingKey: string,
): OAuthStateCoordinatorStub {
  if (!namespace) {
    throw new CoreApiError(503, "service_unavailable", "OAuth state storage is unavailable.");
  }
  const stub = namespace.getByName(routingKey);
  return {
    appendSelectionCandidates: (
      selectionId: string,
      candidates: ReadonlyArray<OAuthSelectionCandidate>,
    ) => stub.appendSelectionCandidates(selectionId, candidates),
    cancelSelection: (selectionId, actor) => stub.cancelSelection(selectionId, actor),
    claimSelection: (selectionId, accountId, actor, idempotencyKey, leaseMs) =>
      leaseMs === undefined
        ? stub.claimSelection(selectionId, accountId, actor, idempotencyKey)
        : stub.claimSelection(selectionId, accountId, actor, idempotencyKey, leaseMs),
    completeSelection: (selectionId, accountId, claimToken, idempotencyKey) =>
      stub.completeSelection(selectionId, accountId, claimToken, idempotencyKey),
    consume: (state) => stub.consume(state),
    create: (state: string, record: OAuthStateRecord) => stub.create(state, record),
    createSelection: (selectionId: string, init: OAuthSelectionInit) =>
      stub.createSelection(selectionId, init),
    finalizeSelection: (selectionId) => stub.finalizeSelection(selectionId),
    getSelection: (selectionId, actor) => stub.getSelection(selectionId, actor),
    releaseSelectionClaim: (selectionId, claimToken) =>
      stub.releaseSelectionClaim(selectionId, claimToken),
  };
}
