import type {
  OAuthSelectionCandidate,
  OAuthSelectionInit,
  OAuthStateCoordinatorStub,
  OAuthStateRecord,
} from "../../../packages/contracts/src/index";

interface StateCallerEnv {
  OAUTH_STATE: {
    getByName(name: string): OAuthStateCoordinatorStub;
  };
}

type RpcCall =
  | { op: "create"; name: string; state: string; record: OAuthStateRecord }
  | { op: "consume"; name: string; state: string }
  | { op: "consumeRace"; name: string; state: string; count: number }
  | { op: "createSelection"; name: string; selectionId: string; init: OAuthSelectionInit }
  | {
      op: "appendSelectionCandidates";
      name: string;
      selectionId: string;
      candidates: ReadonlyArray<OAuthSelectionCandidate>;
    }
  | { op: "finalizeSelection"; name: string; selectionId: string }
  | {
      op: "getSelection";
      name: string;
      selectionId: string;
      actor: { organizationId: string; userId: string };
    }
  | {
      op: "claimSelection";
      name: string;
      selectionId: string;
      accountId: string;
      actor: { brandProfileId: string; organizationId: string; userId: string };
      idempotencyKey: string;
      leaseMs?: number;
    }
  | {
      op: "completeSelection";
      name: string;
      selectionId: string;
      accountId: string;
      claimToken: string;
      idempotencyKey: string;
    }
  | { op: "releaseSelectionClaim"; name: string; selectionId: string; claimToken: string }
  | {
      op: "cancelSelection";
      name: string;
      selectionId: string;
      actor: { organizationId: string; userId: string };
    };

async function invoke(stub: OAuthStateCoordinatorStub, call: RpcCall) {
  switch (call.op) {
    case "create":
      await stub.create(call.state, call.record);
      return { ok: true };
    case "consume":
      return { result: await stub.consume(call.state) };
    case "consumeRace":
      return {
        results: await Promise.all(
          Array.from({ length: call.count }, () => stub.consume(call.state)),
        ),
      };
    case "createSelection":
      await stub.createSelection(call.selectionId, call.init);
      return { ok: true };
    case "appendSelectionCandidates":
      await stub.appendSelectionCandidates(call.selectionId, call.candidates);
      return { ok: true };
    case "finalizeSelection":
      await stub.finalizeSelection(call.selectionId);
      return { ok: true };
    case "getSelection":
      return { result: await stub.getSelection(call.selectionId, call.actor) };
    case "claimSelection":
      return {
        result: await stub.claimSelection(
          call.selectionId,
          call.accountId,
          call.actor,
          call.idempotencyKey,
          call.leaseMs,
        ),
      };
    case "completeSelection":
      return {
        result: await stub.completeSelection(
          call.selectionId,
          call.accountId,
          call.claimToken,
          call.idempotencyKey,
        ),
      };
    case "releaseSelectionClaim":
      return { result: await stub.releaseSelectionClaim(call.selectionId, call.claimToken) };
    case "cancelSelection":
      return { result: await stub.cancelSelection(call.selectionId, call.actor) };
  }
}

const isRpcCall = (value: unknown): value is RpcCall =>
  value instanceof Object && "op" in value && "name" in value;

export default {
  async fetch(request: Request, env: StateCallerEnv) {
    const raw: unknown = await request.json();
    if (!isRpcCall(raw)) {
      return Response.json(
        { error: { message: "Invalid RPC call", name: "TypeError" } },
        { status: 400 },
      );
    }
    const stub = env.OAUTH_STATE.getByName(raw.name);
    try {
      const payload = await invoke(stub, raw);
      return Response.json(payload, { status: 200 });
    } catch (error) {
      return Response.json(
        {
          error: {
            message: error instanceof Error ? error.message : String(error),
            name: error instanceof Error ? error.name : "Error",
          },
        },
        { status: 400 },
      );
    }
  },
};
