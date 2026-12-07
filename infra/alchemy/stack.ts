import * as Alchemy from "alchemy";
import type { State } from "alchemy/State";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";

import { assertValidStageName } from "./stages";

const foundation = Effect.gen(function* () {
  const stage = yield* Alchemy.Stage;
  assertValidStageName(stage);
  return { stage };
});

export const makeMeltiplyStack = <Requirements extends Alchemy.StackServices>(
  state: Layer.Layer<State, never, Requirements>,
) =>
  Alchemy.Stack(
    "meltiply",
    {
      providers: Cloudflare.providers(),
      state,
    },
    foundation,
  );

export const meltiplyStack = makeMeltiplyStack(Cloudflare.state());
