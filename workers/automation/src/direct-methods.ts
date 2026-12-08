import { Effect } from "effect";

import { classifyJobError, configureJobLogging } from "./effect/index";
import type { AutomationEnv } from "./env";
import { runDirectProgram, runOutboxRelayProgram } from "./handler-support";
import type { OutboxRelayResult } from "./outbox";

export async function relayOutboxDirect(env: AutomationEnv): Promise<OutboxRelayResult> {
  const directEnv = { ...env };
  configureJobLogging(directEnv);
  return runDirectProgram(directEnv, runOutboxRelayProgram(directEnv));
}

export async function requestCommentsSyncDirect(
  env: AutomationEnv,
  organizationId: string,
  distributionId: string | null,
): Promise<number> {
  const directEnv = { ...env };
  configureJobLogging(directEnv);
  const program = Effect.flatMap(
    Effect.tryPromise({
      catch: (cause) => classifyJobError(cause),
      try: () => import("./provider-sync"),
    }),
    (module) =>
      module.requestOnDemandCommentsSync(directEnv, {
        distributionId,
        organizationId,
      }),
  );
  return runDirectProgram(directEnv, program);
}
