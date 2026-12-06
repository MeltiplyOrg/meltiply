import type { OAuthSelectionCandidate } from "@meltiply/contracts";
import type { components } from "@meltiply/contracts/schema";
import { DatabaseError, isPlatform, oauthCallbackPath, type Platform } from "@meltiply/domain";
import { errorDiagnostic, log } from "@meltiply/observability";
import {
  createProviderServiceLive,
  failureDiagnostic,
  ProviderAdapterError,
  ProviderService,
  type OAuthConnection,
  type OAuthExchangeResult,
  type ProviderPublicationRequirements,
} from "@meltiply/providers";
import { Cause, Effect, Predicate } from "effect";
import type { Hono } from "hono";

import { CoreApiError } from "../api-errors";
import { requireActor } from "../authorization";
import {
  auditActorFromResolved,
  recordWorkspaceAuditBestEffort,
  recordWorkspaceAuditOnceBestEffort,
} from "../audit";
import { fromPromise } from "../effect/route";
import {
  applicationOrigin,
  type ApiWorkerEnv,
  type ApiWorkerEnvironment,
  type OAuthStateStub,
} from "../env";
import { tokenCipherFor } from "../token-credentials";
import { OAUTH_ROUTING_KEY_PATTERN } from "../validation";
import * as contract from "../contract/platforms";
import { RedirectTo } from "../contract/operation";
import { registerMutation, registerQuery } from "../contract/register";
import type { CoreRouteServices } from "./shared";

type Schemas = components["schemas"];

const base64PaddingPattern = /=+$/;
const deterministicDatabaseErrorPattern = /^(22|23)[0-9A-Z]{3}$/;
const selectionNotFoundMessage = "The OAuth account selection does not exist or has expired.";

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(base64PaddingPattern, "");
}

function randomBase64Url(length: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(length)));
}

function parseOAuthConnectionPayload(plaintext: string, accountId: string): OAuthConnection {
  const parsed: unknown = JSON.parse(plaintext);
  if (!Predicate.isObject(parsed)) {
    throw new TypeError("Invalid connection credentials payload.");
  }
  const accessToken = parsed.accessToken;
  const account = parsed.account;
  const scopes = parsed.scopes;
  const expiresAt = parsed.expiresAt;
  const refreshToken = parsed.refreshToken;
  if (
    !Predicate.isString(accessToken) ||
    !accessToken ||
    !Predicate.isObject(account) ||
    account.id !== accountId ||
    !Array.isArray(scopes) ||
    !scopes.every((scope): scope is string => Predicate.isString(scope)) ||
    (expiresAt !== undefined && !Predicate.isString(expiresAt)) ||
    (refreshToken !== undefined && !Predicate.isString(refreshToken))
  ) {
    throw new TypeError("Invalid connection credentials payload.");
  }
  const avatarUrl = account.avatarUrl;
  const displayName = account.displayName;
  const username = account.username;
  if (
    (avatarUrl !== undefined && !Predicate.isString(avatarUrl)) ||
    (displayName !== undefined && !Predicate.isString(displayName)) ||
    (username !== undefined && !Predicate.isString(username))
  ) {
    throw new TypeError("Invalid connection credentials payload.");
  }
  return {
    accessToken,
    account: {
      avatarUrl,
      displayName,
      id: accountId,
      username,
    },
    expiresAt,
    refreshToken,
    scopes,
  };
}

export async function oauthStateRoutingKey(organizationId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(organizationId));
  return base64Url(new Uint8Array(digest).slice(0, 16));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function oauthStateStub(env: ApiWorkerEnv, routingKey: string): OAuthStateStub {
  if (!env.OAUTH_STATE) {
    throw new CoreApiError(503, "service_unavailable", "OAuth state storage is unavailable.");
  }
  return env.OAUTH_STATE.getByName(routingKey);
}

function oauthCallbackUrl(env: ApiWorkerEnv, provider: Platform): string {
  if (!env.APP_URL) {
    throw new CoreApiError(503, "service_unavailable", "The public API URL is unavailable.");
  }
  let origin: string;
  try {
    origin = applicationOrigin(env);
  } catch {
    throw new CoreApiError(503, "service_unavailable", "The public API URL is not secure.");
  }
  return new URL(oauthCallbackPath(provider), origin).toString();
}

function frontendRedirect(
  env: ApiWorkerEnv,
  provider: Platform,
  outcome: string,
  extraParams?: Record<string, string>,
  pathname = "/channels",
): string {
  if (!env.APP_URL) {
    throw new CoreApiError(
      503,
      "service_unavailable",
      "The frontend redirect target is unavailable.",
    );
  }
  const target = new URL(pathname, env.APP_URL);
  target.searchParams.set("oauth", outcome);
  target.searchParams.set("provider", provider);
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      target.searchParams.set(key, value);
    }
  }
  return target.toString();
}

function oauthExchangeDiagnostic(failure: unknown) {
  return {
    ...errorDiagnostic(failure),
    ...(failure instanceof ProviderAdapterError ? failureDiagnostic(failure) : {}),
  };
}

function oauthExchangeOutcome(failure: unknown): string {
  return failure instanceof ProviderAdapterError &&
    failure.failure.code.endsWith("_selection_required")
    ? "selection_required"
    : "provider_error";
}

function publishingRequirementsBody(
  value: ProviderPublicationRequirements,
): Schemas["PublishingRequirements"] {
  return {
    comment_allowed: value.commentAllowed,
    creator: {
      avatar_url: value.creatorAvatarUrl ?? null,
      display_name: value.creatorDisplayName,
      username: value.creatorUsername,
    },
    duet_allowed: value.duetAllowed,
    max_video_duration_sec: value.maxVideoDurationSeconds,
    platform: value.platform,
    privacy_levels: [...value.privacyLevels],
    stitch_allowed: value.stitchAllowed,
  };
}

function resolveSelectionRoutingKey(
  rawSelectionId: string,
  organizationId: string,
): Effect.Effect<{ routingKey: string; selectionId: string }, CoreApiError> {
  return Effect.gen(function* () {
    const selectionId = rawSelectionId.trim();
    if (selectionId.length < 16 || selectionId.length > 256) {
      return yield* Effect.fail(new CoreApiError(404, "not_found", selectionNotFoundMessage));
    }
    const routingKey = yield* Effect.promise(() => oauthStateRoutingKey(organizationId));
    if (selectionId.includes(".")) {
      const keyPart = selectionId.split(".", 1)[0] ?? "";
      if (OAUTH_ROUTING_KEY_PATTERN.test(keyPart) && keyPart !== routingKey) {
        return yield* Effect.fail(new CoreApiError(404, "not_found", selectionNotFoundMessage));
      }
    }
    return { routingKey, selectionId };
  });
}

export function registerPlatformRoutes(
  app: Hono<ApiWorkerEnvironment>,
  services: CoreRouteServices,
): void {
  const providerLayer = () => createProviderServiceLive(services.registry());

  registerQuery(app, contract.listPlatformCapabilities, () =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      const capabilities = yield* fromPromise(() => core.platformCapabilities());
      return { capabilities };
    }),
  );

  registerQuery(app, contract.listPlatformAccounts, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      const accounts = yield* core.listPlatformAccounts(
        c.env,
        requireActor(c).claims,
        query.brand_profile_id,
      );
      return { accounts };
    }),
  );

  registerQuery(
    app,
    contract.getPlatformPublishingRequirements,
    (c, { account_id: accountId }) =>
      services
        .readPublicationRequirements(
          c.env,
          requireActor(c).claims,
          accountId,
          c.get("requestId"),
          services.registry(),
        )
        .pipe(Effect.map(publishingRequirementsBody)),
    providerLayer,
    { settleInBackground: true },
  );

  registerQuery(app, contract.startPlatformOAuth, (c, { platform: selected }) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      const capability = core
        .platformCapabilities()
        .find((candidate) => candidate.platform === selected);
      if (!capability?.connect_available) {
        return yield* Effect.fail(
          new CoreApiError(
            422,
            "unsupported_capability",
            `${selected} connection is not available.`,
          ),
        );
      }
      const adapter = services.registry().get(selected);
      if (!adapter?.authorizationUrl || !adapter.exchangeAuthorizationCode) {
        return yield* Effect.fail(
          new CoreApiError(503, "provider_unavailable", `${selected} OAuth is not configured.`),
        );
      }
      const actor = requireActor(c);
      const organizationId = actor.workspace.id;
      const routingKey = yield* fromPromise(() => oauthStateRoutingKey(organizationId));
      const state = `${routingKey}.${randomBase64Url(32)}`;
      const verifier = randomBase64Url(32);
      const redirectUri = yield* fromPromise(() => oauthCallbackUrl(c.env, selected));
      yield* fromPromise(() =>
        oauthStateStub(c.env, routingKey).create(state, {
          expires_at: Date.now() + 10 * 60 * 1_000,
          organization_id: organizationId,
          pkce_verifier: verifier,
          provider: selected,
          redirect_path: "/channels",
          user_id: actor.userId,
        }),
      );
      const challenge = yield* fromPromise(() => pkceChallenge(verifier));
      const authorizationUrl = new URL(
        adapter.authorizationUrl({
          codeChallenge: challenge,
          redirectUri,
          state,
        }),
      );
      if (authorizationUrl.protocol !== "https:") {
        return yield* Effect.fail(
          new CoreApiError(
            503,
            "provider_unavailable",
            `${selected} OAuth returned an insecure authorization URL.`,
          ),
        );
      }
      if (c.req.header("Accept")?.includes("application/json")) {
        return { authorization_url: authorizationUrl.toString() };
      }
      return new RedirectTo(authorizationUrl.toString());
    }),
  );

  registerQuery(
    app,
    contract.completePlatformOAuth,
    (c, { platform: selected }, query) =>
      Effect.gen(function* () {
        const redirectTo = (outcome: string) =>
          fromPromise(() => new RedirectTo(frontendRedirect(c.env, selected, outcome)));
        const routingKey = query.state.split(".", 1)[0] ?? "";
        if (!OAUTH_ROUTING_KEY_PATTERN.test(routingKey)) {
          return yield* redirectTo("state_invalid");
        }
        const record = yield* fromPromise(() =>
          oauthStateStub(c.env, routingKey).consume(query.state),
        );
        if (
          !record ||
          record.provider !== selected ||
          record.expires_at <= Date.now() ||
          record.redirect_path !== "/channels"
        ) {
          return yield* redirectTo("state_invalid");
        }
        const providerError = query.error;
        if (providerError) {
          return yield* redirectTo(
            providerError === "access_denied" ? "consent_denied" : "provider_error",
          );
        }
        const authorizationCode = query.code;
        if (!authorizationCode) {
          return yield* redirectTo("missing_code");
        }
        const adapter = services.registry().get(selected);
        if (!adapter?.exchangeAuthorizationCode || !record.pkce_verifier) {
          return yield* redirectTo("provider_unavailable");
        }
        const codeVerifier = record.pkce_verifier;
        const exchanged: OAuthExchangeResult | RedirectTo = yield* Effect.gen(function* () {
          const redirectUri = yield* fromPromise(() => oauthCallbackUrl(c.env, selected));
          const providerService = yield* ProviderService;
          return yield* providerService.exchangeAuthorizationCode(
            selected,
            {
              operationId: "completePlatformOAuth",
              requestId: c.get("requestId"),
            },
            {
              code: authorizationCode,
              codeVerifier,
              redirectUri,
            },
          );
        }).pipe(
          Effect.catchCause((cause) => {
            const failure = Cause.squash(cause);
            const outcome = oauthExchangeOutcome(failure);
            return fromPromise(() => {
              log(
                "warn",
                {
                  environment: c.env.ENVIRONMENT,
                  request_id: c.get("requestId"),
                  service: "api",
                  trace_id: c.get("traceId"),
                  user_id: record.user_id,
                  version: c.env.VERSION,
                },
                {
                  error_code: "provider_exchange_failed",
                  event: "oauth_exchange_failed",
                  message: `${selected} OAuth exchange failed`,
                  outcome,
                  provider: selected,
                  retry_class: "none",
                  ...oauthExchangeDiagnostic(failure),
                },
              );
              return new RedirectTo(frontendRedirect(c.env, selected, outcome));
            });
          }),
        );
        if (exchanged instanceof RedirectTo) return exchanged;
        const discovered = "accounts" in exchanged ? exchanged.accounts : [exchanged];
        const selectionId = `${routingKey}.${randomBase64Url(32)}`;
        const staged: RedirectTo | undefined = yield* Effect.gen(function* () {
          const cipher = tokenCipherFor(c.env);
          yield* fromPromise(() =>
            oauthStateStub(c.env, routingKey).createSelection(selectionId, {
              expires_at: Date.now() + 10 * 60 * 1_000,
              organization_id: record.organization_id,
              platform: selected,
              user_id: record.user_id,
            }),
          );
          const BATCH_SIZE = 50;
          for (let i = 0; i < discovered.length; i += BATCH_SIZE) {
            const chunk = discovered.slice(i, i + BATCH_SIZE);
            const candidates: OAuthSelectionCandidate[] = [];
            for (const account of chunk) {
              const sealed = yield* Effect.tryPromise({
                catch: (cause) =>
                  new DatabaseError({
                    cause,
                    message: "Failed to encrypt candidate OAuth connection.",
                  }),
                try: () => cipher.encrypt(JSON.stringify(account)),
              });
              candidates.push({
                account: {
                  avatar_url: account.account.avatarUrl ?? null,
                  display_name: account.account.displayName ?? null,
                  id: account.account.id,
                  username: account.account.username ?? null,
                },
                encryptedConnection: sealed,
              });
            }
            yield* fromPromise(() =>
              oauthStateStub(c.env, routingKey).appendSelectionCandidates(selectionId, candidates),
            );
          }
          yield* fromPromise(() =>
            oauthStateStub(c.env, routingKey).finalizeSelection(selectionId),
          );
        }).pipe(
          Effect.as(undefined),
          Effect.catchCause((cause) =>
            fromPromise(() => {
              log(
                "error",
                {
                  environment: c.env.ENVIRONMENT,
                  request_id: c.get("requestId"),
                  service: "api",
                  trace_id: c.get("traceId"),
                  user_id: record.user_id,
                  version: c.env.VERSION,
                },
                {
                  error_code: "oauth_staging_failed",
                  event: "oauth_staging_failed",
                  outcome: "connection_failed",
                  provider: selected,
                  retry_class: "client_retry",
                  ...errorDiagnostic(Cause.squash(cause)),
                },
              );
              return new RedirectTo(frontendRedirect(c.env, selected, "connection_failed"));
            }),
          ),
        );
        if (staged instanceof RedirectTo) return staged;
        return yield* fromPromise(
          () =>
            new RedirectTo(
              frontendRedirect(
                c.env,
                selected,
                "select_account",
                { selection_id: selectionId },
                "/channels/connect",
              ),
            ),
        );
      }),
    providerLayer,
    {
      onInvalidQuery: (c, { platform }) =>
        fromPromise(() => new RedirectTo(frontendRedirect(c.env, platform, "state_invalid"))),
    },
  );

  registerMutation(
    app,
    contract.disconnectPlatformAccount,
    (c, { idempotencyKey: disconnectKey, params: { account_id: accountId } }) =>
      Effect.gen(function* () {
        yield* services
          .revokeConnection(c.env, requireActor(c).claims, accountId, services.registry())
          .pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() =>
                log(
                  "warn",
                  {
                    environment: c.env.ENVIRONMENT,
                    request_id: c.get("requestId"),
                    service: "api",
                    trace_id: c.get("traceId"),
                    version: c.env.VERSION,
                  },
                  {
                    error_code: "provider_revoke_failed",
                    event: "oauth_remote_revoke_failed",
                    outcome: "ignored",
                    retry_class: "none",
                    ...errorDiagnostic(Cause.squash(cause)),
                  },
                ),
              ),
            ),
          );
        const core = yield* fromPromise(services.service);
        const result = yield* core.disconnectPlatform(
          c.env,
          requireActor(c).claims,
          accountId,
          disconnectKey,
        );
        const actor = requireActor(c);
        yield* recordWorkspaceAuditOnceBestEffort(
          c.env,
          {
            action: "channel.disconnected",
            actor: auditActorFromResolved(actor),
            before: { account_id: accountId },
            orgId: actor.workspace.id,
            targetId: accountId,
            targetType: "channel",
          },
          "channel.disconnect",
          disconnectKey,
        );
        return { replayed: result.replayed };
      }),
    providerLayer,
  );

  registerQuery(app, contract.getOAuthSelection, (c, { selection_id: rawSelectionId }) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const { routingKey, selectionId } = yield* resolveSelectionRoutingKey(
        rawSelectionId,
        actor.workspace.id,
      );
      const selection = yield* fromPromise(() =>
        oauthStateStub(c.env, routingKey).getSelection(selectionId, {
          organizationId: actor.workspace.id,
          userId: actor.userId,
        }),
      );
      if (!selection) {
        return yield* Effect.fail(new CoreApiError(404, "not_found", selectionNotFoundMessage));
      }
      return selection;
    }),
  );

  registerMutation(
    app,
    contract.confirmOAuthSelection,
    (c, { body, idempotencyKey: key, params: { selection_id: rawSelectionId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const { routingKey, selectionId } = yield* resolveSelectionRoutingKey(
          rawSelectionId,
          actor.workspace.id,
        );
        const { account_id: accountId, brand_profile_id: brandProfileId } = body;
        const brandProfileService = yield* fromPromise(services.brandProfiles);
        const profile = yield* brandProfileService.getBrandProfile(
          c.env,
          actor.claims,
          brandProfileId,
        );
        if (profile.deleted_at !== null) {
          return yield* Effect.fail(
            new CoreApiError(
              409,
              "brand_profile_deleted",
              "The brand profile is deleted and cannot accept new data.",
            ),
          );
        }
        const claim = yield* fromPromise(() =>
          oauthStateStub(c.env, routingKey).claimSelection(
            selectionId,
            accountId,
            {
              brandProfileId,
              organizationId: actor.workspace.id,
              userId: actor.userId,
            },
            key,
          ),
        );
        if (claim.status === "not_found") {
          return yield* Effect.fail(new CoreApiError(404, "not_found", selectionNotFoundMessage));
        }
        if (claim.status === "replayed") {
          return { replayed: true };
        }
        if (claim.status === "invalid_account") {
          return yield* Effect.fail(new CoreApiError(400, "invalid_request", claim.message));
        }
        if (claim.status === "conflict") {
          return yield* Effect.fail(new CoreApiError(409, "invalid_state", claim.message));
        }
        const cipher = tokenCipherFor(c.env);
        const plaintext = yield* Effect.tryPromise({
          catch: () =>
            new CoreApiError(
              500,
              "internal_error",
              "Failed to decrypt OAuth connection credentials.",
            ),
          try: () => cipher.decrypt(claim.encryptedConnection),
        });
        const connection: OAuthConnection = yield* Effect.try({
          catch: () =>
            new CoreApiError(500, "internal_error", "Invalid connection credentials payload."),
          try: () => parseOAuthConnectionPayload(plaintext, accountId),
        });
        if (!isPlatform(claim.platform)) {
          return yield* Effect.fail(
            new CoreApiError(
              500,
              "internal_error",
              "The authorization state carries an unsupported platform.",
            ),
          );
        }
        yield* services
          .saveConnection(
            c.env,
            claim.platform,
            {
              brandProfileId,
              organizationId: claim.organizationId,
              userId: claim.userId,
            },
            connection,
          )
          .pipe(
            Effect.as(undefined),
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                const failure = Cause.squash(cause);
                const databaseCause = failure instanceof DatabaseError ? failure.cause : undefined;
                const deterministicDatabaseFailure =
                  databaseCause !== null &&
                  typeof databaseCause === "object" &&
                  "code" in databaseCause &&
                  typeof databaseCause.code === "string" &&
                  deterministicDatabaseErrorPattern.test(databaseCause.code);
                if (failure instanceof CoreApiError || deterministicDatabaseFailure) {
                  yield* fromPromise(() =>
                    oauthStateStub(c.env, routingKey).releaseSelectionClaim(
                      selectionId,
                      claim.claimToken,
                    ),
                  );
                }
                return yield* Effect.failCause(cause);
              }),
            ),
          );
        const completed = yield* fromPromise(() =>
          oauthStateStub(c.env, routingKey).completeSelection(
            selectionId,
            accountId,
            claim.claimToken,
            key,
          ),
        );
        if (!completed) {
          return yield* Effect.fail(
            new CoreApiError(
              409,
              "invalid_state",
              "The selection confirmation could not be finalized. Please restart authorization.",
            ),
          );
        }
        yield* recordWorkspaceAuditBestEffort(c.env, {
          action: "channel.connected",
          actor: auditActorFromResolved(actor),
          after: {
            account_id: accountId,
            brand_profile_id: brandProfileId,
            platform: claim.platform,
          },
          orgId: actor.workspace.id,
          requestId: c.get("requestId"),
          targetId: accountId,
          targetType: "channel",
        });
        return { replayed: false };
      }),
  );

  registerMutation(
    app,
    contract.cancelOAuthSelection,
    (c, { params: { selection_id: rawSelectionId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const { routingKey, selectionId } = yield* resolveSelectionRoutingKey(
          rawSelectionId,
          actor.workspace.id,
        );
        const result = yield* fromPromise(() =>
          oauthStateStub(c.env, routingKey).cancelSelection(selectionId, {
            organizationId: actor.workspace.id,
            userId: actor.userId,
          }),
        );
        if (result.status === "not_found") {
          return yield* Effect.fail(new CoreApiError(404, "not_found", selectionNotFoundMessage));
        }
        if (result.status === "conflict") {
          return yield* Effect.fail(new CoreApiError(409, "invalid_state", result.message));
        }
        return { replayed: false };
      }),
  );
}
