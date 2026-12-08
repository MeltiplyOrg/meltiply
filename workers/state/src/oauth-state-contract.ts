import type { Effect } from "effect";
import type { OAuthStateCoordinatorStub } from "@meltiply/contracts";

import type { OAuthStateCoordinatorShape } from "./oauth-state-methods";

type PromiseRpcShape<Shape> = {
  [Method in keyof Shape]: Shape[Method] extends (
    ...args: infer Args
  ) => Effect.Effect<infer Result, never, never>
    ? (...args: Args) => Promise<Result>
    : never;
};

type MutuallyAssignable<Left, Right> = Left extends Right
  ? Right extends Left
    ? true
    : false
  : false;

type AssertTrue<Value extends true> = Value;

export type OAuthStatePromiseContractMatchesEffectShape = AssertTrue<
  MutuallyAssignable<
    PromiseRpcShape<Omit<OAuthStateCoordinatorShape<never>, "alarm">>,
    OAuthStateCoordinatorStub
  >
>;
