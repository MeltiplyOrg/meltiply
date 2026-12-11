import { Option, Schema } from "effect";

import { captureAuthJwt, clearAuthJwt } from "./auth-token";
import { getApiBaseUrl } from "./env";

export interface AuthUser {
  email: string;
  emailVerified?: boolean;
  id: string;
  image?: string | null;
  name?: string | null;
  twoFactorEnabled?: boolean;
}

interface AuthSession {
  expiresAt: string | Date;
  id: string;
  impersonatedBy?: string | null;
  token?: string;
  userId: string;
}

interface AuthSessionResult {
  session: AuthSession;
  user: AuthUser;
}

interface AuthTokenResult {
  token?: string | null;
  user?: AuthUser;
  twoFactorRedirect?: boolean;
}

const authUserSchema = Schema.Struct({
  email: Schema.String,
  emailVerified: Schema.optional(Schema.Boolean),
  id: Schema.String,
  image: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.NullOr(Schema.String)),
  twoFactorEnabled: Schema.optional(Schema.Boolean),
});

const authSessionResultSchema = Schema.Struct({
  session: Schema.Struct({
    expiresAt: Schema.String,
    id: Schema.String,
    impersonatedBy: Schema.optional(Schema.NullOr(Schema.String)),
    token: Schema.optional(Schema.String),
    userId: Schema.String,
  }),
  user: authUserSchema,
});

const authTokenResultSchema = Schema.Struct({
  token: Schema.optional(Schema.NullOr(Schema.String)),
  twoFactorRedirect: Schema.optional(Schema.Boolean),
  user: Schema.optional(authUserSchema),
});

const authErrorBodySchema = Schema.Struct({
  error: Schema.optional(Schema.Struct({ message: Schema.optional(Schema.String) })),
  message: Schema.optional(Schema.String),
});

interface SignInCredentials {
  email: string;
  password: string;
}

interface SignUpCredentials extends SignInCredentials {
  name: string;
  setupSecret?: string;
  invitationToken?: string;
  workspaceName?: string;
}

async function parseAuthError(response: Response): Promise<Error> {
  const fallback = `Authentication request failed with status ${response.status}`;
  try {
    const parsed = Schema.decodeUnknownOption(authErrorBodySchema)(await response.json());
    if (Option.isSome(parsed)) {
      const message = parsed.value.message || parsed.value.error?.message;
      if (message) return new Error(message);
    }
    return new Error(fallback);
  } catch {
    return new Error(fallback);
  }
}

function authFetch(path: string, init: RequestInit): Promise<Response> {
  return fetch(`${getApiBaseUrl()}/api/auth/${path}`, { ...init, credentials: "include" });
}

function postAuthJson(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return authFetch(path, {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...headers },
    method: "POST",
  });
}

async function requireOk(response: Response): Promise<Response> {
  if (!response.ok) throw await parseAuthError(response);
  return response;
}

async function getSession(): Promise<AuthSessionResult | null> {
  const response = await requireOk(
    await authFetch("get-session", { headers: { Accept: "application/json" }, method: "GET" }),
  );
  captureAuthJwt(response);
  const parsed = Schema.decodeUnknownOption(authSessionResultSchema)(await response.json());
  if (Option.isNone(parsed)) {
    clearAuthJwt();
    return null;
  }
  return parsed.value;
}

function requestDeviceAuthorization(
  endpoint: "device" | "device/approve" | "device/code" | "device/deny",
  init: RequestInit,
  query?: URLSearchParams,
): Promise<Response> {
  const search = query?.toString();
  return authFetch(`${endpoint}${search ? `?${search}` : ""}`, init);
}

async function signInEmail(credentials: SignInCredentials): Promise<AuthTokenResult> {
  const response = await requireOk(await postAuthJson("sign-in/email", credentials));
  return Schema.decodeUnknownSync(authTokenResultSchema)(await response.json());
}

async function signUpEmail({
  setupSecret,
  invitationToken,
  workspaceName,
  ...credentials
}: SignUpCredentials): Promise<AuthTokenResult> {
  const callbackURL = invitationToken
    ? `${window.location.origin}/invitations/accept?token=${encodeURIComponent(invitationToken)}`
    : `${window.location.origin}/sign-in?verified=1`;
  const response = await requireOk(
    await postAuthJson(
      "sign-up/email",
      {
        ...credentials,
        callbackURL,
        ...(workspaceName ? { workspace_name: workspaceName } : {}),
      },
      {
        ...(setupSecret ? { "X-Setup-Secret": setupSecret } : {}),
        ...(invitationToken ? { "X-Invitation-Token": invitationToken } : {}),
      },
    ),
  );
  return Schema.decodeUnknownSync(authTokenResultSchema)(await response.json());
}

// Trades the single-use operator link for a browser session on this host.
async function acceptImpersonation(token: string): Promise<void> {
  await requireOk(await postAuthJson("impersonation/accept", { token }));
  clearAuthJwt();
}

async function signOut(): Promise<void> {
  try {
    await postAuthJson("sign-out", {});
  } finally {
    clearAuthJwt();
  }
}

async function requestPasswordReset(params: { email: string }): Promise<void> {
  await requireOk(
    await postAuthJson("request-password-reset", {
      ...params,
      redirectTo: `${window.location.origin}/sign-in?recovery=1`,
    }),
  );
}

async function resetPassword(params: { newPassword: string; token: string }): Promise<void> {
  await requireOk(await postAuthJson("reset-password", params));
}

async function verifyEmail(params: { token: string }): Promise<void> {
  await requireOk(
    await authFetch(`verify-email?${new URLSearchParams(params)}`, { method: "GET" }),
  );
}

async function changePassword(params: {
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  await requireOk(await postAuthJson("change-password", { ...params, revokeOtherSessions: true }));
}

export type DeploymentMode = "selfhost" | "cloud";

export interface SetupStatus {
  initialized: boolean;
  deploymentMode: DeploymentMode;
}

async function setupStatus(): Promise<SetupStatus> {
  const response = await requireOk(await authFetch("setup-status", { cache: "no-store" }));
  const data: unknown = await response.json();
  if (
    !data ||
    typeof data !== "object" ||
    !("initialized" in data) ||
    typeof data.initialized !== "boolean"
  ) {
    throw new Error("Invalid installation status. Try again.");
  }
  const deploymentMode = "deploymentMode" in data ? data.deploymentMode : "selfhost";
  if (deploymentMode !== "selfhost" && deploymentMode !== "cloud") {
    throw new Error("Invalid installation status. Try again.");
  }
  return { initialized: data.initialized, deploymentMode };
}

async function resendVerification(email: string): Promise<void> {
  await requireOk(
    await postAuthJson("send-verification-email", {
      email,
      callbackURL: `${window.location.origin}/sign-in?verified=1`,
    }),
  );
}

async function verifySecondFactor(code: string, backup = false): Promise<void> {
  const path = backup ? "verify-backup-code" : "verify-totp";
  await requireOk(await postAuthJson(`two-factor/${path}`, { code, trustDevice: false }));
}

function validatedTotpUri(value: string): string {
  const uri = new URL(value);
  if (uri.protocol !== "otpauth:" || uri.hostname !== "totp" || !uri.searchParams.get("secret")) {
    throw new Error("Invalid authenticator enrollment.");
  }
  return uri.href;
}

async function manageTwoFactor(
  action: "enable" | "disable" | "generate-backup-codes",
  password: string,
): Promise<{ totpURI?: string; backupCodes?: string[] }> {
  const response = await requireOk(await postAuthJson(`two-factor/${action}`, { password }));
  const data: unknown = await response.json();
  if (!data || typeof data !== "object") throw new Error("Invalid security response.");
  const totpURI =
    "totpURI" in data && typeof data.totpURI === "string"
      ? validatedTotpUri(data.totpURI)
      : undefined;
  const backupCodes =
    "backupCodes" in data &&
    Array.isArray(data.backupCodes) &&
    data.backupCodes.length > 0 &&
    data.backupCodes.every((code: unknown): code is string => typeof code === "string")
      ? data.backupCodes
      : undefined;
  if (action !== "disable" && (!backupCodes || (action === "enable" && !totpURI))) {
    throw new Error("Incomplete authenticator enrollment.");
  }
  return {
    ...(totpURI === undefined ? {} : { totpURI }),
    ...(backupCodes === undefined ? {} : { backupCodes }),
  };
}

export const authClient = {
  acceptImpersonation,
  requestDeviceAuthorization,
  changePassword,
  requestPasswordReset,
  getSession,
  resetPassword,
  signInEmail,
  signOut,
  signUpEmail,
  verifyEmail,
  setupStatus,
  resendVerification,
  verifySecondFactor,
  manageTwoFactor,
};
