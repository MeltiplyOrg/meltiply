import type { BetterAuthInstance } from "@meltiply/auth";

// Default deny: a session an operator is viewing as must not list or mint other
// credentials, or change the account. Only these Better Auth calls stay open.
const OPEN_WHILE_IMPERSONATING = new Set([
  "GET /api/auth/get-session",
  "GET /api/auth/setup-status",
  "POST /api/auth/impersonation/accept",
]);

export function allowedWhileImpersonating(method: string, path: string): boolean {
  return OPEN_WHILE_IMPERSONATING.has(`${method} ${path}`);
}

// Resolved by Better Auth itself, so every cookie name and bearer form it accepts is covered.
export async function impersonating(auth: BetterAuthInstance, request: Request): Promise<boolean> {
  if (!request.headers.has("cookie") && !request.headers.has("authorization")) return false;
  const resolved = await auth.getSession(request.headers);
  return Boolean(resolved?.session.impersonatedBy);
}

export function impersonationRestrictedResponse(): Response {
  return Response.json(
    {
      code: "impersonation_restricted",
      message: "Account and credential changes are not available while viewing as a user.",
    },
    { status: 403 },
  );
}

// A bearer token carries no "don't remember me" cookie, so the 30-minute expiry is pinned here.
export function withoutSessionRefresh(request: Request): Request {
  const url = new URL(request.url);
  url.searchParams.set("disableRefresh", "true");
  return new Request(url, request);
}
