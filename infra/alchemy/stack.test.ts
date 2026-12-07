import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { inMemoryState } from "alchemy";
import * as Effect from "effect/Effect";

import { makeMeltiplyStack } from "./stack";

const { test, deploy } = Test.make({
  providers: Cloudflare.providers(),
  state: inMemoryState(),
  dev: true,
  sidecar: false,
  stage: "dev_openbot",
});

test(
  "deploys the empty foundation against in-memory state",
  Effect.gen(function* () {
    const output = yield* deploy(makeMeltiplyStack(inMemoryState()), { stage: "dev_openbot" });
    expect(output).toEqual({ stage: "dev_openbot" });
  }),
);
