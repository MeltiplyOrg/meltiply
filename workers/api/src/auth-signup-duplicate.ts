import { Predicate } from "effect";

import type { DatabaseBinding } from "./bindings";
import { lazySystemPoolFor } from "./database-module";
import { clonedJsonRecord } from "./request-json";

// In cloud mode a duplicate-email sign-up must look like a fresh sign-up, or the
// public endpoint becomes an account-enumeration oracle. BetterAuth answers a
// verified duplicate with 422 USER_ALREADY_EXISTS*, but an unverified duplicate
// with 200 {token: null, user: <existing>}; both are normalized to the fresh
// success shape, and neither may mutate bootstrap state for the real account.
export async function isDuplicateSignUpResponse(response: Response): Promise<boolean> {
  const body = await clonedJsonRecord(response);
  const code = body?.code;
  return Predicate.isString(code) && code.startsWith("USER_ALREADY_EXISTS");
}

export interface ExistingAuthUser {
  created_at: Date | string;
  email: string;
  email_verified: boolean;
  id: string;
  image: string | null;
  name: string;
  two_factor_enabled: boolean | null;
  updated_at: Date | string;
}

export async function existingAuthUserByEmail(
  database: DatabaseBinding,
  email: string,
): Promise<ExistingAuthUser | null> {
  const pool = await lazySystemPoolFor(database);
  const result = await pool.query<ExistingAuthUser>(
    `SELECT id, name, email, "emailVerified" AS email_verified, image,
            "createdAt" AS created_at, "updatedAt" AS updated_at,
            "twoFactorEnabled" AS two_factor_enabled
     FROM "user"
     WHERE lower(email) = lower($1)
     LIMIT 1`,
    [email],
  );
  return result.rows[0] ?? null;
}

function randomAuthUserId(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

// A fresh-looking user for the verified-duplicate answer: same shape as a real
// sign-up success (token null while verification is pending) but with a
// throwaway id, so probing an already-registered verified address reveals
// neither that the account exists nor its real identifier.
export function freshSignUpUser(email: string, name: string, image: string | null) {
  const now = new Date().toISOString();
  return {
    createdAt: now,
    email,
    emailVerified: false,
    id: randomAuthUserId(),
    image,
    name,
    twoFactorEnabled: false,
    updatedAt: now,
  };
}
