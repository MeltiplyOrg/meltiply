import { lazySystemPoolFor } from "./database-module";
import type { DatabaseBinding } from "./bindings";

const SENSITIVE_CREDENTIAL_PATHS = new Set([
  "/api/auth/change-email",
  "/api/auth/change-password",
  "/api/auth/delete-user",
  "/api/auth/set-password",
]);

export function isSensitiveCredentialPath(path: string): boolean {
  return (
    SENSITIVE_CREDENTIAL_PATHS.has(path) ||
    path.startsWith("/api/auth/passkey/") ||
    path.startsWith("/api/auth/two-factor/")
  );
}

export async function sessionImpersonatedBy(
  database: DatabaseBinding,
  request: Request,
): Promise<string | null> {
  const token = sessionTokenFromRequest(request);
  if (!token) return null;
  try {
    const pool = await lazySystemPoolFor(database);
    const result = await pool.query<{ impersonated_by: string | null }>(
      `SELECT "impersonatedBy" AS impersonated_by FROM "session"
       WHERE token = $1 AND "expiresAt" > now()
       LIMIT 1`,
      [token],
    );
    return result.rows[0]?.impersonated_by ?? null;
  } catch {
    return null;
  }
}

function sessionTokenFromRequest(request: Request): string | undefined {
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (bearer) return bearer.split(".")[0];
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "better-auth.session_token") {
      const raw = rest.join("=");
      try {
        return decodeURIComponent(raw).split(".")[0];
      } catch {
        return raw.split(".")[0];
      }
    }
  }
  return undefined;
}
