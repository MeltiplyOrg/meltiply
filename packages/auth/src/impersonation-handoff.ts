import type { BetterAuthPlugin } from "better-auth";
import { z } from "zod";

/**
 * App-host half of operator impersonation. The operator console lives on another host, so it
 * hands over the new session token in a link and this endpoint turns it into the app cookie.
 * The token is replaced on first use, which makes the link single-use.
 */
export async function impersonationHandoff() {
  const { APIError, createAuthEndpoint } = await import("better-auth/api");
  const { setSessionCookie } = await import("better-auth/cookies");
  const invalidLink = () =>
    new APIError("UNAUTHORIZED", {
      code: "impersonation_link_invalid",
      message: "This impersonation link is no longer valid.",
    });
  return {
    id: "impersonation-handoff",
    endpoints: {
      acceptImpersonation: createAuthEndpoint(
        "/impersonation/accept",
        { method: "POST", body: z.object({ token: z.string().min(1) }) },
        async (context) => {
          const { token } = context.body;
          const found = await context.context.internalAdapter.findSession(token);
          if (
            !found ||
            !("impersonatedBy" in found.session) ||
            !found.session.impersonatedBy ||
            found.session.expiresAt <= new Date()
          ) {
            throw invalidLink();
          }
          const session = await context.context.internalAdapter.updateSession(token, {
            token: crypto.randomUUID(),
          });
          if (!session) throw invalidLink();
          // "Don't remember me" keeps Better Auth from ever sliding the 30-minute expiry.
          await setSessionCookie(context, { session, user: found.user }, true);
          return context.json({ accepted: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
