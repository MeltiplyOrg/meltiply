import { Effect } from "effect";

import { endImpersonation, getImpersonationStatus } from "./api";
import { clearAuthJwt } from "./auth-token";
import { runQueryEffect } from "./effect/runtime";

// Signing out is refused while viewing as a user, so leaving always goes through here.
export async function exitImpersonation(): Promise<void> {
  const returnUrl = await runQueryEffect(
    Effect.gen(function* () {
      const { return_url } = yield* getImpersonationStatus();
      yield* endImpersonation();
      return return_url;
    }),
  );
  clearAuthJwt();
  window.location.assign(returnUrl ?? "/sign-in");
}
