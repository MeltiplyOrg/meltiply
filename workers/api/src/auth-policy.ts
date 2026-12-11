import type { BetterAuthInstance, JwtIdentity } from "@meltiply/auth";
import { Effect } from "effect";
import { CoreApiError } from "./api-errors";
import { sha256Hex } from "./crypto";
import { lazySystemPoolFor, lazyWithSystemTransactionEffect } from "./database-module";
import {
  existingAuthUserByEmail,
  freshSignUpUser,
  isDuplicateSignUpResponse,
} from "./auth-signup-duplicate";
import {
  bindBootstrapIntent,
  discardBootstrapIntent,
  recordBootstrap,
  recordBootstrapIntent,
  signedUpSubject,
  withoutWorkspaceName,
} from "./auth-bootstrap";
import {
  deviceCodeRequest,
  deviceDecisionRequest,
  deviceTokenRequest,
  deviceVerificationRequest,
  noStore,
} from "./device-authorization";
import { deploymentSettings, requiresEmailVerification, type ApiWorkerEnv } from "./env";
import { Database, type DatabaseBinding } from "./bindings";
import { isSensitiveCredentialPath, sessionImpersonatedBy } from "./auth-impersonation-guard";
import { clonedJsonRecord, clonedStringField } from "./request-json";
import { workspaceName } from "./contract/fields";

const controlCharactersPattern = /[\x00-\x1F\x7F]/;
// Hyperdrive pools in transaction mode, so only transaction-level advisory locks are safe:
// https://developers.cloudflare.com/hyperdrive/concepts/connection-pooling/
const BOOTSTRAP_LOCK_KEY = 7_321_541;

async function installationInitialized(database: DatabaseBinding): Promise<boolean> {
  const pool = await lazySystemPoolFor(database);
  const result = await pool.query<{ initialized: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM "user") AS initialized`,
  );
  return result.rows[0]?.initialized === true;
}

async function requestEmail(request: Request): Promise<string | undefined> {
  return (await clonedStringField(request, "email"))?.toLowerCase();
}

async function pendingInvitationEmail(
  database: DatabaseBinding,
  token: string,
): Promise<{ email: string } | null> {
  const pool = await lazySystemPoolFor(database);
  const tokenHash = await sha256Hex(token);
  const result = await pool.query<{ email: string }>(
    `SELECT email
     FROM workspace_invitations
     WHERE token_hash = $1
       AND accepted_at IS NULL
       AND revoked_at IS NULL
       AND expires_at > now()
     LIMIT 1`,
    [tokenHash],
  );
  return result.rows[0] ?? null;
}

async function withBootstrapLock<T>(
  database: DatabaseBinding,
  operation: () => Promise<T>,
): Promise<T> {
  return Effect.runPromise(
    lazyWithSystemTransactionEffect((client) =>
      client
        .query("SELECT pg_advisory_xact_lock($1)", [BOOTSTRAP_LOCK_KEY])
        .pipe(Effect.flatMap(() => Effect.promise(operation))),
    ).pipe(Effect.provideService(Database, database)),
  );
}

async function invitationTokenGateResponse(
  database: DatabaseBinding,
  request: Request,
  token: string,
): Promise<Response | null> {
  const invitation = await pendingInvitationEmail(database, token);
  if (!invitation) {
    return Response.json(
      {
        code: "INVITATION_INVALID",
        message: "The invitation is invalid, expired, or already used.",
      },
      { status: 403 },
    );
  }
  const email = await requestEmail(request);
  if (!email || email !== invitation.email.toLowerCase()) {
    return Response.json(
      {
        code: "INVITATION_EMAIL_MISMATCH",
        message: "This invitation was issued to a different email address.",
      },
      { status: 403 },
    );
  }
  return null;
}

function invitationRequiredResponse(): Response {
  return Response.json(
    {
      code: "INVITATION_REQUIRED",
      message: "This installation is invite-only. Ask an administrator for an invitation.",
    },
    { status: 403 },
  );
}

async function profileValidationResponse(request: Request): Promise<Response | null> {
  const body = await clonedJsonRecord(request);
  if (!body) {
    return Response.json({ message: "Expected a JSON object." }, { status: 400 });
  }
  if (
    "name" in body &&
    (typeof body.name !== "string" ||
      !body.name.trim() ||
      body.name.length > 100 ||
      controlCharactersPattern.test(body.name))
  ) {
    return Response.json(
      { message: "Name must contain 1–100 characters without control characters." },
      { status: 400 },
    );
  }
  if (
    "image" in body &&
    body.image !== null &&
    (typeof body.image !== "string" ||
      body.image.length > 2048 ||
      URL.parse(body.image)?.protocol !== "https:")
  ) {
    return Response.json(
      { message: "Profile image must be an HTTPS URL of at most 2048 characters." },
      { status: 400 },
    );
  }
  return null;
}

async function validSetupSecret(env: ApiWorkerEnv, request: Request): Promise<boolean> {
  const expected = env.AUTH_SETUP_SECRET;
  if (!expected || expected.length < 32) return false;
  const supplied = request.headers.get("X-Setup-Secret") ?? "";
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(expected),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(supplied));
  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(expected));
}
async function signUpWorkspaceName(request: Request): Promise<string | undefined | Response> {
  const body = await clonedJsonRecord(request);
  if (!body || !("workspace_name" in body)) return undefined;
  if (body.workspace_name === undefined || body.workspace_name === null) return undefined;
  const parsed = workspaceName("workspace_name").safeParse(body.workspace_name);
  if (parsed.success) return parsed.data;
  return Response.json(
    { message: parsed.error.issues[0]?.message ?? "workspace_name is invalid." },
    { status: 400 },
  );
}

export function authPolicyHandler(
  env: ApiWorkerEnv,
  database: DatabaseBinding,
  auth: BetterAuthInstance,
): BetterAuthInstance {
  return {
    handler: async (request) => {
      const path = new URL(request.url).pathname;
      // The Better Auth admin plugin routes are not shipped: typed
      // /operator/v1 routes cover every mutating operator action with an
      // audit entry, so the plugin surface stays a plain 404 on every host.
      // The plugin itself remains registered only for ban enforcement.
      if (path.startsWith("/api/auth/admin/")) {
        return Response.json(
          { code: "NOT_FOUND", message: "The requested route was not found." },
          { status: 404 },
        );
      }
      if (request.method === "POST" && isSensitiveCredentialPath(path)) {
        const impersonatedBy = await sessionImpersonatedBy(database, request);
        if (impersonatedBy) {
          return Response.json(
            {
              code: "impersonation_restricted",
              message: "Sensitive account changes are not available while viewing as a user.",
            },
            { status: 403 },
          );
        }
      }
      const settings = deploymentSettings(env);
      if (path === "/api/auth/setup-status" && request.method === "GET") {
        const initialized = await installationInitialized(database);
        if (
          settings.setupSecretRequired &&
          !initialized &&
          (env.AUTH_SETUP_SECRET?.length ?? 0) < 32
        ) {
          return Response.json(
            {
              message:
                "Configure AUTH_SETUP_SECRET with at least 32 random characters before initial setup.",
            },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }
        return Response.json(
          { deploymentMode: settings.mode, initialized },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      if (path === "/api/auth/sign-up/email" && request.method === "POST") {
        const initialized = await installationInitialized(database);
        const token = request.headers.get("X-Invitation-Token")?.trim() ?? "";
        if (token && (initialized || settings.openSignUp)) {
          const gate = await invitationTokenGateResponse(database, request, token);
          if (gate) return gate;
        }
        const workspaceName = await signUpWorkspaceName(request);
        if (workspaceName instanceof Response) return workspaceName;
        const invalidProfile = await profileValidationResponse(request);
        if (invalidProfile) return invalidProfile;
        const email = await requestEmail(request);
        // One sign-up flow for both modes; the deployment settings decide
        // who may sign up without an invitation and whether a duplicate
        // sign-up is masked behind a generic success (open sign-up only,
        // so an account-existence oracle cannot be used against strangers).
        const openSignUp = async (): Promise<Response> => {
          if (!settings.openSignUp && !token) return invitationRequiredResponse();
          const existing =
            settings.openSignUp && email ? await existingAuthUserByEmail(database, email) : null;
          const response = await auth.handler(await withoutWorkspaceName(request));
          if (response.ok) {
            // Only a genuinely new sign-up (no pre-existing account for the
            // email) earns the bootstrap name. A duplicate attempt — even one
            // BetterAuth answers by replacing an unverified account — must not
            // write bootstrap state under the replacement subject.
            const subject = await signedUpSubject(response);
            if (subject && settings.openSignUp && existing === null) {
              await recordBootstrap(database, subject, workspaceName);
            }
            return response;
          }
          if (settings.openSignUp && (await isDuplicateSignUpResponse(response))) {
            const name = (await clonedStringField(request, "name")) ?? "User";
            // Echo the request's own (already profile-validated) image, never
            // the existing account's: a stored image must not become an
            // account-existence oracle for unauthenticated probers.
            const image = await clonedStringField(request, "image");
            return Response.json(
              { token: null, user: freshSignUpUser(email ?? "", name, image ?? null) },
              { status: 200 },
            );
          }
          return response;
        };
        if (!initialized && settings.setupSecretRequired) {
          return withBootstrapLock(database, async () => {
            if (await installationInitialized(database)) {
              // The outer gate saw an uninitialized install and skipped the
              // token check; a racing first sign-up changed that, so gate now.
              if (token) {
                const gate = await invitationTokenGateResponse(database, request, token);
                if (gate) return gate;
              }
              return openSignUp();
            }
            if (!(await validSetupSecret(env, request))) {
              const configured = (env.AUTH_SETUP_SECRET?.length ?? 0) >= 32;
              return Response.json(
                {
                  message: configured
                    ? "The setup secret is invalid."
                    : "Configure AUTH_SETUP_SECRET with at least 32 random characters before initial setup.",
                },
                { status: configured ? 403 : 503 },
              );
            }
            if (email) await recordBootstrapIntent(database, email, workspaceName);
            const response = await auth.handler(await withoutWorkspaceName(request));
            if (response.ok) {
              const subject = await signedUpSubject(response);
              await recordBootstrap(database, subject, workspaceName);
              if (subject && email) await bindBootstrapIntent(database, email, subject);
            } else if (response.status < 500 && email) {
              await discardBootstrapIntent(database, email);
            }
            return response;
          });
        }
        return openSignUp();
      }
      if (request.method === "POST" && path === "/api/auth/update-user") {
        const invalidProfile = await profileValidationResponse(request);
        if (invalidProfile) return invalidProfile;
      }
      if (path === "/api/auth/device/code" && request.method === "POST") {
        const sanitized = await deviceCodeRequest(request);
        if (sanitized instanceof Response) return sanitized;
        return noStore(await auth.handler(sanitized));
      }
      if (path === "/api/auth/device" && request.method === "GET") {
        return deviceVerificationRequest(database, auth, request);
      }
      if (
        request.method === "POST" &&
        (path === "/api/auth/device/approve" || path === "/api/auth/device/deny")
      ) {
        return deviceDecisionRequest(database, auth, request);
      }
      if (path === "/api/auth/device/token" && request.method === "POST") {
        return deviceTokenRequest(env, database, auth, request);
      }
      const response = await auth.handler(request);
      if (path.startsWith("/api/auth/device") || path === "/api/auth/get-session") {
        return noStore(response);
      }
      return response;
    },
    getSession: auth.getSession,
  };
}

export async function activeIdentity(
  env: ApiWorkerEnv,
  database: DatabaseBinding,
  identity: JwtIdentity,
): Promise<JwtIdentity> {
  if (!identity.sessionId)
    throw new CoreApiError(401, "authentication_required", "Authentication is required.");
  const pool = await lazySystemPoolFor(database);
  const result = await pool.query<{
    client_channel: "web" | "cli" | "unknown";
    email: string;
    email_verified: boolean;
    impersonated_by: string | null;
    name: string;
    suspended_at: Date | string | null;
  }>(
    `SELECT u.email, u.name, u."emailVerified" AS email_verified, iu.suspended_at,
            s."clientChannel" AS client_channel, s."impersonatedBy" AS impersonated_by
     FROM "session" s
     JOIN "user" u ON u.id = s."userId"
     LEFT JOIN users iu ON iu.auth_user_id = u.id
     WHERE s.id = $1 AND u.id = $2 AND s."expiresAt" > now()`,
    [identity.sessionId, identity.subject],
  );
  const account = result.rows[0];
  if (!account)
    throw new CoreApiError(401, "authentication_required", "Authentication is required.");
  if (account.suspended_at !== null) {
    throw new CoreApiError(403, "account_suspended", "This account is suspended.");
  }
  const verificationBypassed = !requiresEmailVerification(env);
  if (!account.email_verified && !verificationBypassed) {
    throw new CoreApiError(403, "email_verification_required", "Verify your email to continue.");
  }
  return {
    ...identity,
    clientChannel: account.client_channel,
    email: account.email,
    emailVerified: account.email_verified || verificationBypassed,
    ...(account.impersonated_by ? { impersonatedBy: account.impersonated_by } : {}),
    name: account.name,
  };
}
