import {
  type AccessClaims,
  type BetterAuthInstance,
  bearerToken,
  type JwtIdentity,
  type SessionClaims,
} from "@meltiply/auth";
import { CONTRACT_VERSION } from "@meltiply/contracts";
import type { components } from "@meltiply/contracts/schema";
import {
  createRequestId,
  errorDiagnostic,
  elapsedMilliseconds,
  nativeTraceparent,
  addNativeFollowsFromLink,
  parseTraceparent,
  formatTraceparent,
  log,
  withNativeSpan,
} from "@meltiply/observability";
import { PROVIDER_MEDIA_ROUTE_PREFIX } from "@meltiply/storage";
import { Hono, type Context } from "hono";
import { matchedRoutes } from "hono/route";
import { bodyLimit } from "hono/body-limit";

import { resolveActor } from "./actor-resolution";
import type { ResolvedActor } from "./actor-types";
import { CoreApiError } from "./api-errors";
import {
  apiBindings,
  Database,
  hasConnectionString,
  type ApiBindings,
  type ApiRuntimeEnv,
  type DatabaseBinding,
  type ApiWorkerEnvironment,
} from "./bindings";
import { enforceWorkspaceCapabilities, requireActor } from "./authorization";
import { activeIdentity } from "./auth-policy";
import { scheduleBackgroundWork } from "./background-continuation";
import {
  betterAuthFor,
  checkAuthRateLimit,
  type AuthRateLimitAction,
  type AuthRateLimitResult,
} from "./better-auth";
import { registerBillingRoutes } from "./billing-routes";
import { registerCoreRoutes, type CoreRouteDependencies } from "./core-routes";
import { lazyAuthenticatedPoolFor, lazySystemPoolFor } from "./database-module";
import type { ApiWorkerEnv } from "./env";
import { readinessComponents, type ReadinessComponent } from "./readiness";
import { accessVerifierFor, allowedOriginsFor, jwtVerifierFor } from "./verifier-cache";
import { flowExplorerEnabled, flowRecorderFor, registerFlowRoutes } from "./flow-observability";
import { registerInstallationRoutes } from "./installation-routes";
import { registerOnboardingRoutes } from "./onboarding";
import { registerReportingRoutes } from "./reporting-routes";
import type { ReportingDependencies } from "./reporting-layer";
import { registerOperatorRoutes, type OperatorRouteDependencies } from "./operator-routes";
import { scheduleEagerOutboxRelay } from "./outbox-relay";
import { Effect, Context as Services, type Layer } from "effect";

import { CurrentUserService, createCurrentUserServiceLive } from "./effect/services/current-user";
import { runWorkerEffect } from "./effect/runtime";
import { errorResponse, jsonResponse } from "./responses";

const invitationPathPattern = /^\/api\/v1\/workspace-invitations\/[^/]+$/;
const oauthCallbackPathPattern = /^\/api\/v1\/platforms\/[^/]+\/callback$/;

type UserProfile = components["schemas"]["UserProfile"];

export interface ApiDependencies extends CoreRouteDependencies, OperatorRouteDependencies {
  authRateLimiter?: (
    env: ApiWorkerEnv,
    action: AuthRateLimitAction,
    request: Request,
  ) => Promise<AuthRateLimitResult>;
  bindings?: (env: ApiRuntimeEnv) => ApiBindings;
  betterAuth?: BetterAuthInstance | ((env: ApiWorkerEnv) => BetterAuthInstance);
  currentUserServiceLayer?: Layer.Layer<CurrentUserService, never, never>;
  reportingServiceLayer?: ReportingDependencies["reportingServiceLayer"];
  loadCurrentUser?: (env: ApiWorkerEnv, claims: SessionClaims) => Promise<UserProfile | null>;
  polarFetch?: typeof fetch;
  resolveActor?: (
    env: ApiWorkerEnv,
    identity: JwtIdentity,
    request: Request,
    requestId: string,
  ) => Promise<ResolvedActor>;
  verifyJwtToken?: (env: ApiWorkerEnv, token: string) => Promise<JwtIdentity>;
  verifyAccessToken?: (env: ApiWorkerEnv, token: string) => Promise<AccessClaims>;
  probeDatabase?: (env: ApiWorkerEnv, component: "DB_SYSTEM" | "DB_AUTHENTICATED") => Promise<void>;
}

const errorBodyProbeBytes = 8 * 1024;

function observabilityRoute(c: Parameters<typeof matchedRoutes>[0]): string {
  const routes = matchedRoutes(c);
  for (let index = routes.length - 1; index >= 0; index -= 1) {
    const route = routes[index]?.path;
    if (route && !route.endsWith("*")) return route;
  }
  return "/unmatched";
}

export async function responseErrorCode(response: Response): Promise<string | undefined> {
  if (
    response.status < 400 ||
    !response.headers.get("Content-Type")?.includes("application/json")
  ) {
    return undefined;
  }
  const declaredLength = Number(response.headers.get("Content-Length"));
  if (
    Number.isSafeInteger(declaredLength) &&
    (declaredLength < 0 || declaredLength > errorBodyProbeBytes)
  ) {
    return undefined;
  }
  try {
    const stream = response.clone().body;
    if (!stream) return undefined;
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let buffered = 0;
    let oversized = false;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        const value: unknown = result.value;
        if (!(value instanceof Uint8Array)) continue;
        buffered += value.byteLength;
        if (buffered > errorBodyProbeBytes) {
          oversized = true;
          break;
        }
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (oversized) return undefined;
    const bytes = new Uint8Array(buffered);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!body || typeof body !== "object" || !("error" in body)) {
      return undefined;
    }
    const error = body.error;
    if (!error || typeof error !== "object" || !("code" in error)) {
      return undefined;
    }
    return typeof error.code === "string" ? error.code : undefined;
  } catch {
    return undefined;
  }
}

type DatabaseComponent = "DB_SYSTEM" | "DB_AUTHENTICATED";

async function probeHyperdrive(
  database: DatabaseBinding,
  component: DatabaseComponent,
): Promise<void> {
  const pool =
    component === "DB_SYSTEM"
      ? await lazySystemPoolFor(database)
      : await lazyAuthenticatedPoolFor(database);

  const client = await pool.connect();
  try {
    await client.query("SELECT 1");
    client.release();
  } catch (cause) {
    client.release(true);
    throw cause;
  }
}

function readinessCacheKey(env: ApiWorkerEnv, database: DatabaseBinding): string {
  return [
    env.ENVIRONMENT,
    database.system?.connectionString ?? "",
    database.authenticated?.connectionString ?? "",
  ].join("\u0000");
}

const readinessCacheTtlMilliseconds = 30_000;

function requestAuthFields(c: Context<ApiWorkerEnvironment>) {
  const identity = c.get("identity");
  const actor = c.get("actor");
  return {
    client_channel: identity?.clientChannel ?? "unknown",
    auth_method: identity ? "session_jwt" : "unknown",
    ...(identity?.sessionId ? { credential_id: identity.sessionId } : {}),
    ...(actor ? { actor_id: actor.userId } : {}),
  };
}

function authRateLimitAction(path: string): AuthRateLimitAction {
  if (path === "/api/auth/device/code") return "device-code";
  if (path === "/api/auth/device/token") return "device-token";
  if (path === "/api/auth/device") return "device-verify";
  if (path === "/api/auth/device/approve" || path === "/api/auth/device/deny") {
    return "device-approval";
  }
  if (path.startsWith("/api/auth/sign-in/")) return "sign-in";
  if (path.startsWith("/api/auth/two-factor/")) return "two-factor";
  if (path === "/api/auth/change-password") return "change-password";
  if (path.startsWith("/api/auth/sign-up/")) return "sign-up";
  if (path.startsWith("/api/auth/request-password-reset")) {
    return "request-password-reset";
  }
  if (path.startsWith("/api/auth/reset-password")) return "reset-password";
  if (path.startsWith("/api/auth/send-verification-email")) {
    return "send-verification-email";
  }
  return "generic";
}

function upstreamTraceFields(trace: NonNullable<ReturnType<typeof parseTraceparent>>) {
  return {
    "meltiply.upstream_span_id": trace.spanId,
    "meltiply.upstream_trace_id": trace.traceId,
  };
}

async function traceRequestMiddleware(
  c: Context<ApiWorkerEnvironment, "*">,
  next: () => Promise<void>,
) {
  const startedAt = performance.now();
  const requestId = createRequestId(c.req.header("X-Request-ID"));
  const incomingTrace = parseTraceparent(c.req.header("traceparent"));
  await withNativeSpan(
    `${c.req.method} ${observabilityRoute(c)}`,
    {
      "http.request.method": c.req.method,
      "server.address": new URL(c.req.url).hostname,
      "url.scheme": new URL(c.req.url).protocol.replace(":", ""),
    },
    async (span) => {
      addNativeFollowsFromLink(span, c.req.header("traceparent"));
      const nativeTrace = parseTraceparent(nativeTraceparent(span));
      const upstreamDistinct =
        incomingTrace !== null && incomingTrace.traceId !== nativeTrace?.traceId;
      if (upstreamDistinct) span.setAttributes(upstreamTraceFields(incomingTrace));
      const traceId = nativeTrace?.traceId ?? incomingTrace?.traceId ?? requestId;
      c.set("requestId", requestId);
      c.set("traceId", traceId);
      c.set(
        "traceparent",
        nativeTrace
          ? formatTraceparent(nativeTrace)
          : incomingTrace
            ? formatTraceparent(incomingTrace)
            : undefined,
      );
      try {
        await next();
      } catch (error) {
        span.setStatus({ code: "error" });
        throw error;
      }
      c.header("X-Request-ID", requestId);
      c.header("X-Trace-ID", traceId);
      const route = observabilityRoute(c);
      const errorCode = await responseErrorCode(c.res);
      span.updateName(`${c.req.method} ${route}`);
      span.setAttributes({
        "http.response.status_code": c.res.status,
        "http.route": route,
        ...(errorCode ? { error_code: errorCode } : {}),
        request_id: requestId,
      });
      if (c.res.status >= 500) span.setStatus({ code: "error" });
      log(
        "info",
        {
          environment: c.env.ENVIRONMENT,
          request_id: requestId,
          route,
          service: "api",
          trace_id: traceId,
          version: c.env.VERSION,
        },
        {
          ...requestAuthFields(c),
          ...(errorCode ? { error_code: errorCode } : {}),
          event: "http_request",
          latency_ms: elapsedMilliseconds(startedAt),
          method: c.req.method,
          outcome: c.res.status,
          ...(upstreamDistinct ? upstreamTraceFields(incomingTrace) : {}),
          ...(route === "/unmatched" ? { path: c.req.path } : {}),
          retry_class: c.res.status === 429 || c.res.status >= 500 ? "client_retry" : "none",
        },
      );
    },
  );
}

export function createApiApp(dependencies: ApiDependencies = {}) {
  const app = new Hono<ApiWorkerEnvironment>();
  let readinessCache:
    | { components: ReadinessComponent[]; expiresAt: number; key: string }
    | undefined;
  const resolveBetterAuth = async (
    env: ApiWorkerEnv,
    bindings: ApiBindings,
  ): Promise<BetterAuthInstance> => {
    const configured = dependencies.betterAuth;
    if (!configured) {
      const verifyAccess = dependencies.verifyAccessToken;
      return betterAuthFor(
        env,
        bindings,
        verifyAccess ? (token) => verifyAccess(env, token) : undefined,
      );
    }
    return typeof configured === "function" ? configured(env) : configured;
  };
  const verifyJwtToken = async (c: Context<ApiWorkerEnvironment>, token: string) => {
    if (dependencies.verifyJwtToken) return dependencies.verifyJwtToken(c.env, token);
    let identity: JwtIdentity;
    try {
      identity = await jwtVerifierFor(c.env)(token);
    } catch {
      throw new CoreApiError(401, "authentication_required", "Authentication is required.");
    }
    return activeIdentity(c.env, Services.get(c.var.bindings, Database), identity);
  };
  const resolveRequestActor = (c: Context<ApiWorkerEnvironment>, identity: JwtIdentity) =>
    dependencies.resolveActor
      ? dependencies.resolveActor(c.env, identity, c.req.raw, c.get("requestId"))
      : resolveActor(
          Services.get(c.var.bindings, Database),
          identity,
          c.req.raw,
          c.get("requestId"),
          c.env,
        );
  const authRateLimiter = (c: Context<ApiWorkerEnvironment>, action: AuthRateLimitAction) =>
    dependencies.authRateLimiter
      ? dependencies.authRateLimiter(c.env, action, c.req.raw)
      : checkAuthRateLimit(Services.get(c.var.bindings, Database), action, c.req.raw);
  const verifyAccessToken =
    dependencies.verifyAccessToken ??
    ((env: ApiWorkerEnv, token: string) => accessVerifierFor(env)(token));
  app.use("*", traceRequestMiddleware);
  app.use("*", async (c, next) => {
    c.set("bindings", (dependencies.bindings ?? apiBindings)(c.env));
    await next();
  });
  const corsMiddlewareFor = (allowCredentials: boolean) => {
    const exposedHeaders = allowCredentials
      ? "X-Request-ID, ETag, Retry-After, Idempotency-Replayed, Set-Auth-JWT, Set-Auth-Token"
      : "X-Request-ID, ETag, Retry-After, Idempotency-Replayed";
    return async (c: Context<ApiWorkerEnvironment>, next: () => Promise<void>) => {
      const origin = c.req.header("Origin");
      if (origin && !allowedOriginsFor(c.env).has(origin)) {
        return errorResponse(
          c.get("requestId"),
          403,
          "invalid_request",
          "The origin is not allowed.",
        );
      }

      const applyCorsHeaders = () => {
        if (!origin) return;
        c.header("Access-Control-Allow-Origin", origin);
        if (allowCredentials) {
          c.header("Access-Control-Allow-Credentials", "true");
        }
        c.header("Vary", "Origin");
        c.header("Access-Control-Expose-Headers", exposedHeaders);
      };

      if (c.req.method === "OPTIONS") {
        applyCorsHeaders();
        c.header(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type, X-Request-ID, X-Workspace-ID, X-Setup-Secret, X-Invitation-Token, Idempotency-Key, If-None-Match",
        );
        c.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        c.header("Access-Control-Max-Age", "600");
        return c.body(null, 204);
      }
      await next();
      applyCorsHeaders();
    };
  };
  app.use("/api/v1/*", corsMiddlewareFor(false));
  app.use("/api/auth/*", corsMiddlewareFor(true));
  app.use("/api/auth/*", bodyLimit({ maxSize: 16 * 1024 }));

  app.use("/operator/v1/*", async (c, next) => {
    const expectedHost = c.env.OPERATOR_HOSTNAME?.trim().toLowerCase();
    const requestHost = new URL(c.req.url).hostname.toLowerCase();
    const token = c.req.header("Cf-Access-Jwt-Assertion");
    if (!expectedHost || requestHost !== expectedHost || !token) {
      return errorResponse(
        c.get("requestId"),
        403,
        "operator_authentication_required",
        "Cloudflare Access operator authentication is required.",
      );
    }
    try {
      c.set("operator", await verifyAccessToken(c.env, token));
    } catch {
      return errorResponse(
        c.get("requestId"),
        403,
        "operator_authentication_required",
        "Cloudflare Access operator authentication is required.",
      );
    }
    await next();
  });

  app.all("/api/auth/*", async (c) => {
    if (hasConnectionString(Services.get(c.var.bindings, Database).system)) {
      const action = authRateLimitAction(c.req.path);
      const result = await authRateLimiter(c, action);
      if (result.status === "limited") {
        const retryAfter =
          result.retryAfterSeconds !== undefined
            ? { "Retry-After": String(result.retryAfterSeconds) }
            : undefined;
        if (action === "device-token") {
          // RFC 8628 section 3.5 requires a top-level slow_down error on device token polling.
          return Response.json(
            {
              error: "slow_down",
              error_description: "Polling too frequently. Wait before retrying.",
            },
            {
              headers: {
                "Cache-Control": "no-store",
                Pragma: "no-cache",
                ...retryAfter,
              },
              status: 400,
            },
          );
        }
        return errorResponse(
          c.get("requestId"),
          429,
          "rate_limited",
          "Too many authentication attempts. Retry later.",
          [],
          retryAfter,
        );
      }
    }
    const auth = await resolveBetterAuth(c.env, c.var.bindings);
    return auth.handler(c.req.raw);
  });

  app.use(
    "/api/v1/workspace-invitations/*",
    async (c: Context<ApiWorkerEnvironment, "/api/v1/workspace-invitations/*">, next) => {
      if (
        c.req.method === "POST" &&
        c.req.path.endsWith("/accept") &&
        hasConnectionString(Services.get(c.var.bindings, Database).system)
      ) {
        const result = await authRateLimiter(c, "invitation-accept");
        if (result.status === "limited") {
          return errorResponse(
            c.get("requestId"),
            429,
            "rate_limited",
            "Too many invitation attempts. Retry later.",
            [],
            result.retryAfterSeconds !== undefined
              ? { "Retry-After": String(result.retryAfterSeconds) }
              : undefined,
          );
        }
      }
      await next();
    },
  );

  app.use("/api/v1/*", async (c: Context<ApiWorkerEnvironment, "/api/v1/*">, next) => {
    const publicPath =
      c.req.path === "/api/v1/health" ||
      c.req.path === "/api/v1/ready" ||
      (c.req.method === "GET" && invitationPathPattern.test(c.req.path)) ||
      (c.req.method === "POST" && c.req.path === "/api/v1/webhooks/polar") ||
      c.req.path.startsWith(PROVIDER_MEDIA_ROUTE_PREFIX) ||
      oauthCallbackPathPattern.test(c.req.path);
    if (publicPath || c.req.method === "OPTIONS") {
      await next();
      return;
    }
    const token = bearerToken(c.req.header("Authorization"));
    if (!token) {
      return errorResponse(
        c.get("requestId"),
        401,
        "authentication_required",
        "Authentication is required.",
      );
    }
    try {
      const identity = await verifyJwtToken(c, token);
      c.set("identity", identity);
      c.set("actor", await resolveRequestActor(c, identity));
    } catch (cause) {
      if (cause instanceof CoreApiError && cause.status < 500) {
        return errorResponse(c.get("requestId"), cause.status, cause.code, cause.message);
      }
      throw cause;
    }
    await next();
  });

  app.use("/api/v1/*", enforceWorkspaceCapabilities);

  app.get("/api/v1/health", (c) =>
    jsonResponse(
      {
        contract_version: CONTRACT_VERSION,
        environment: c.env.ENVIRONMENT,
        status: "ok",
        version: c.env.VERSION,
      },
      200,
      c.get("requestId"),
    ),
  );

  app.get("/api/v1/ready", async (c) => {
    const database = Services.get(c.var.bindings, Database);
    const cacheKey = readinessCacheKey(c.env, database);
    const components = readinessComponents(c.env, c.var.bindings);
    if (
      readinessCache &&
      readinessCache.key === cacheKey &&
      readinessCache.expiresAt > Date.now() &&
      components.every((component) => component.status === "ready")
    ) {
      return jsonResponse(
        { components: readinessCache.components, status: "ready" },
        200,
        c.get("requestId"),
      );
    }
    const probeDatabase = (component: DatabaseComponent) =>
      dependencies.probeDatabase
        ? dependencies.probeDatabase(c.env, component)
        : probeHyperdrive(database, component);
    // ast-grep-ignore: no-unbounded-promise-all-map-ts -- readinessComponents() returns a fixed internal list (~10-12 entries by construction; only the two DB probes do network work).
    await Promise.all(
      components.map(async (component) => {
        if (
          (component.name !== "DB_SYSTEM" && component.name !== "DB_AUTHENTICATED") ||
          component.status !== "ready"
        ) {
          return;
        }
        const binding = component.name === "DB_SYSTEM" ? database.system : database.authenticated;
        if (!hasConnectionString(binding)) return;
        try {
          await probeDatabase(component.name);
        } catch (cause) {
          component.status = "unavailable";
          log(
            "error",
            {
              environment: c.env.ENVIRONMENT,
              request_id: c.get("requestId"),
              route: "/api/v1/ready",
              service: "api",
              trace_id: c.get("traceId"),
              version: c.env.VERSION,
            },
            {
              component: component.name,
              error_code: "dependency_probe_failed",
              event: "dependency_probe_failed",
              ...errorDiagnostic(cause),
              outcome: "unavailable",
              retry_class: "platform_retry",
            },
          );
        }
      }),
    );
    const ready = components.every((component) => component.status === "ready");
    if (ready) {
      readinessCache = {
        components: components.map(({ name, status }) => ({ name, status })),
        expiresAt: Date.now() + readinessCacheTtlMilliseconds,
        key: cacheKey,
      };
    } else {
      readinessCache = undefined;
    }
    return jsonResponse(
      { components, status: ready ? "ready" : "unavailable" },
      ready ? 200 : 503,
      c.get("requestId"),
    );
  });

  let flowObserveChain: Promise<void> = Promise.resolve();
  app.use("/api/v1/*", async (c: Context<ApiWorkerEnvironment, "/api/v1/*">, next) => {
    if (
      c.req.path === "/api/v1/health" ||
      c.req.path === "/api/v1/ready" ||
      c.req.path.startsWith(PROVIDER_MEDIA_ROUTE_PREFIX)
    ) {
      await next();
      return;
    }
    const database = Services.get(c.var.bindings, Database);
    if (!flowExplorerEnabled(c.env) || !hasConnectionString(database.system)) {
      await next();
      return;
    }
    const recorder = flowRecorderFor(c.env, database);
    const actor = c.get("actor");
    const orgId = actor?.workspace.id;
    const requestId = c.get("requestId");
    const traceId = c.get("traceId");
    try {
      await next();
    } finally {
      const status = c.res.status;
      const outcome =
        status >= 500
          ? {
              errorCode: "internal_error",
              retryable: true,
              status: "failed" as const,
            }
          : status >= 400
            ? {
                errorCode: "client_error",
                retryable: false,
                status: "failed" as const,
              }
            : { status: "succeeded" as const };
      const route = observabilityRoute(c);
      const observe = () =>
        (async () => {
          const runId = await recorder.startRun({
            entrypoint: route,
            metadata: {
              http_method: c.req.method,
              route,
            },
            orgId,
            requestId,
            traceId,
          });
          if (!runId) return;
          const authStepId = orgId
            ? await recorder.recordStep({
                nodeKey: "auth",
                operation: "verify_session",
                orgId,
                requestId,
                runId,
                service: "api",
                traceId,
              })
            : null;
          const coreStepId = await recorder.recordStep({
            nodeKey: "core",
            operation: `${c.req.method} ${route}`,
            orgId,
            requestId,
            runId,
            service: "api",
            traceId,
          });
          if (authStepId) await recorder.finishStep(authStepId, outcome);
          if (coreStepId) await recorder.finishStep(coreStepId, outcome);
          await recorder.finishRun(runId, outcome);
        })();
      flowObserveChain = flowObserveChain.then(observe, observe);
      if (c.env.ENVIRONMENT === "test") {
        await flowObserveChain;
      } else {
        scheduleBackgroundWork(c, flowObserveChain);
      }
    }
  });

  app.use("/api/v1/*", async (c: Context<ApiWorkerEnvironment, "/api/v1/*">, next) => {
    await next();
    scheduleEagerOutboxRelay(c);
  });
  app.use("/operator/v1/*", async (c: Context<ApiWorkerEnvironment, "/operator/v1/*">, next) => {
    await next();
    scheduleEagerOutboxRelay(c);
  });
  app.get("/api/v1/users/me", async (c) => {
    const actor = requireActor(c);
    const layer =
      dependencies.currentUserServiceLayer ??
      createCurrentUserServiceLive(c.env, actor.claims, dependencies.loadCurrentUser);

    const program = Effect.gen(function* () {
      const service = yield* CurrentUserService;
      return yield* service.getCurrentUser;
    }).pipe(
      Effect.withSpan("users.me.get", {
        attributes: {
          "organization.id": actor.workspace.id,
          "user.id": actor.userId,
        },
      }),
    );

    return runWorkerEffect(c, program, { layer });
  });

  registerCoreRoutes(app, dependencies);
  registerInstallationRoutes(app);
  registerOnboardingRoutes(app);
  registerReportingRoutes(app, {
    reportingServiceLayer: dependencies.reportingServiceLayer,
  });
  registerOperatorRoutes(app, dependencies);
  registerBillingRoutes(app, dependencies);
  registerFlowRoutes(app);

  app.notFound((c) =>
    errorResponse(c.get("requestId"), 404, "not_found", "The route was not found."),
  );

  app.onError((cause, c) => {
    log(
      "error",
      {
        environment: c.env?.ENVIRONMENT ?? "test",
        request_id: c.get("requestId"),
        route: observabilityRoute(c),
        service: "api",
        trace_id: c.get("traceId"),
        version: c.env?.VERSION ?? "test",
      },
      {
        ...requestAuthFields(c),
        error_code: "internal_error",
        event: "request_failed",
        outcome: "internal_error",
        retry_class: "client_retry",
        ...errorDiagnostic(cause),
      },
    );
    return errorResponse(
      c.get("requestId"),
      500,
      "internal_error",
      "An unexpected error occurred.",
    );
  });

  return app;
}
