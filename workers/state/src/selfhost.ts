import { DurableObject, tracing } from "cloudflare:workers";
import { Effect } from "effect";
import type {
  CancelSelectionResult,
  ClaimSelectionResult,
  OAuthSelectionCandidate,
  OAuthSelectionInit,
  OAuthSelectionPublic,
  OAuthStateCoordinatorStub,
  OAuthStateRecord,
} from "@meltiply/contracts";

import {
  createOAuthStateCoordinatorShape,
  stateWorkerNotFoundBody,
  type OAuthStateEffectStorage,
} from "./oauth-state-runtime";
import { registerNativeTracing } from "@meltiply/observability";

registerNativeTracing(tracing);

interface StateWorkerEnv {
  OAUTH_STATE: DurableObjectNamespace<OAuthStateCoordinator>;
}

function effectifyStorage(storage: DurableObjectState["storage"]): OAuthStateEffectStorage {
  return {
    deleteMany: (keys) =>
      Effect.promise(async () => {
        await storage.delete([...keys]);
      }),
    deleteOne: (key) =>
      Effect.promise(async () => {
        await storage.delete(key);
      }),
    get: (key) => Effect.promise(() => storage.get(key)),
    getAlarm: Effect.promise(() => storage.getAlarm()),
    list: (options) => Effect.promise(() => storage.list(options)),
    putMany: (entries) => Effect.promise(() => storage.put(entries)),
    putOne: (key, value) => Effect.promise(() => storage.put(key, value)),
    setAlarm: (scheduledTime) => Effect.promise(() => storage.setAlarm(scheduledTime)),
    transaction: (effect) =>
      Effect.orDie(Effect.promise(() => storage.transaction(() => Effect.runPromise(effect)))),
  };
}

export class OAuthStateCoordinator
  extends DurableObject<StateWorkerEnv>
  implements OAuthStateCoordinatorStub
{
  private readonly shape;

  constructor(ctx: DurableObjectState, env: StateWorkerEnv) {
    super(ctx, env);
    this.shape = createOAuthStateCoordinatorShape(effectifyStorage(ctx.storage));
  }

  create(state: string, record: OAuthStateRecord): Promise<void> {
    return Effect.runPromise(this.shape.create(state, record));
  }

  consume(state: string): Promise<OAuthStateRecord | null> {
    return Effect.runPromise(this.shape.consume(state));
  }

  createSelection(selectionId: string, init: OAuthSelectionInit): Promise<void> {
    return Effect.runPromise(this.shape.createSelection(selectionId, init));
  }

  appendSelectionCandidates(
    selectionId: string,
    candidates: ReadonlyArray<OAuthSelectionCandidate>,
  ): Promise<void> {
    return Effect.runPromise(this.shape.appendSelectionCandidates(selectionId, candidates));
  }

  finalizeSelection(selectionId: string): Promise<void> {
    return Effect.runPromise(this.shape.finalizeSelection(selectionId));
  }

  getSelection(
    selectionId: string,
    actor: { organizationId: string; userId: string },
  ): Promise<OAuthSelectionPublic | null> {
    return Effect.runPromise(this.shape.getSelection(selectionId, actor));
  }

  claimSelection(
    selectionId: string,
    accountId: string,
    actor: { brandProfileId: string; organizationId: string; userId: string },
    idempotencyKey: string,
    leaseMs?: number,
  ): Promise<ClaimSelectionResult> {
    return Effect.runPromise(
      this.shape.claimSelection(selectionId, accountId, actor, idempotencyKey, leaseMs),
    );
  }

  completeSelection(
    selectionId: string,
    accountId: string,
    claimToken: string,
    idempotencyKey: string,
  ): Promise<boolean> {
    return Effect.runPromise(
      this.shape.completeSelection(selectionId, accountId, claimToken, idempotencyKey),
    );
  }

  releaseSelectionClaim(selectionId: string, claimToken: string): Promise<boolean> {
    return Effect.runPromise(this.shape.releaseSelectionClaim(selectionId, claimToken));
  }

  cancelSelection(
    selectionId: string,
    actor: { organizationId: string; userId: string },
  ): Promise<CancelSelectionResult> {
    return Effect.runPromise(this.shape.cancelSelection(selectionId, actor));
  }

  alarm(): Promise<void> {
    return Effect.runPromise(this.shape.alarm());
  }
}

export default {
  fetch() {
    return Response.json(stateWorkerNotFoundBody(), { status: 404 });
  },
} satisfies ExportedHandler<StateWorkerEnv>;
