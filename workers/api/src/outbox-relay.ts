import { Context as Services } from "effect";
import type { Context } from "hono";

import { runBackgroundContinuation } from "./background-continuation";
import { Automation, type ApiWorkerEnvironment } from "./bindings";

const mutatingHttpMethods = new Set(["DELETE", "PATCH", "POST", "PUT"]);

export function scheduleEagerOutboxRelay(c: Context<ApiWorkerEnvironment>): void {
  if (!mutatingHttpMethods.has(c.req.method)) return;
  if (c.res.status >= 400) return;
  const automation = Services.get(c.var.bindings, Automation).relay;
  if (!automation) return;

  runBackgroundContinuation(c, {
    errorCode: "outbox_eager_relay_failed",
    errorRetryClass: "platform_retry",
    event: "outbox_eager_relay",
    perform: () => automation.relayOutbox(),
    onSuccess: (result) => ({
      relayed_claimed: result.claimed,
      relayed_dead: result.dead,
      relayed_failed: result.failed,
      relayed_published: result.published,
      retry_class: result.failed > 0 ? "platform_retry" : "none",
    }),
  });
}
