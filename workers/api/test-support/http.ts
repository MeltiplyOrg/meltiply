import type { SessionClaims } from "@meltiply/auth";
import { Effect, Predicate } from "effect";

import { createApiApp, type ApiDependencies } from "../src/app";
import type { ApiWorkerEnv } from "../src/env";
import { fakeBrandProfileService, fakeCoreService, fakeEnv } from "./fakes";

export const organizationId = "00000000-0000-4000-8000-000000000001";
export const brandProfileId = "00000000-0000-4000-8000-000000000111";
export const distributionId = "00000000-0000-4000-8000-000000000301";
export const commentId = "00000000-0000-4000-8000-000000000901";
export const queueId = "00000000-0000-4000-8000-000000000601";
export const postId = "00000000-0000-4000-8000-000000000501";
export const accountId = "00000000-0000-4000-8000-000000000401";

export const env = fakeEnv({
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  ENVIRONMENT: "test",
});

export type Role = "admin" | "editor" | "viewer";
const userId = "00000000-0000-4000-8000-000000000011";

export function claimsFor(role: Role): SessionClaims {
  return {
    organizationId,
    organizationRole: role,
    subject: role,
    userId,
  };
}

export type RequestBody =
  | string
  | number
  | boolean
  | null
  | readonly RequestBody[]
  | { readonly [key: string]: RequestBody | undefined };

export const inboundTrace = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
export const traceIdOf = (traceparent: string | undefined) => traceparent?.split("-")[1];
export const unexpected = (..._arguments: never[]) =>
  Effect.die(new Error("unexpected service call"));

export const envelope = (code: string, message: string) =>
  `{"error":{"code":"${code}","details":[],"issues":[],"message":${JSON.stringify(message)},"request_id":"request-1","retryable":false}}`;

export const unknownField = "The request contains an unknown field.";
export const noKey = envelope(
  "idempotency_key_required",
  "A non-empty Idempotency-Key of at most 200 characters is required.",
);

export interface Call {
  body?: RequestBody;
  dependencies?: Partial<ApiDependencies>;
  environment?: ApiWorkerEnv;
  headers?: Record<string, string>;
  key?: string | null;
  method?: string;
  path: string;
  role?: Role;
}

export async function send({
  body,
  dependencies = {},
  environment = env,
  headers,
  key = "key-1",
  method = "GET",
  path,
  role = "admin",
}: Call) {
  const claims = claimsFor(role);
  const app = createApiApp({
    brandProfileService: fakeBrandProfileService(),
    coreService: fakeCoreService(),
    resolveActor: async () => ({
      authUserId: claims.subject,
      claims,
      displayName: "Alpha",
      email: "alpha@example.test",
      isInstallationOwner: false,
      role,
      userId,
      workspace: { id: organizationId, name: "Alpha", slug: "alpha" },
    }),
    verifyJwtToken: async () => ({
      email: "alpha@example.test",
      name: "Alpha",
      subject: claims.subject,
    }),
    ...dependencies,
  });
  const response = await app.request(
    path,
    {
      body: body === undefined || Predicate.isString(body) ? body : JSON.stringify(body),
      headers: {
        Authorization: "Bearer test-only.jwt",
        "X-Request-ID": "request-1",
        ...(key === null || method === "GET" ? {} : { "Idempotency-Key": key }),
        ...headers,
      },
      method,
    },
    environment,
  );
  return { headers: response.headers, status: response.status, text: await response.text() };
}

type Method<Service> = {
  [Name in keyof Service]: Service[Name] extends (...args: never[]) => infer _Result ? Name : never;
}[keyof Service];

type Invocation<Function> = Function extends (...args: infer Arguments) => infer Result
  ? { arguments: Arguments; result: Result }
  : never;

export function recorderOf<Service>() {
  return <Name extends Method<Service>>(
    _name: Name,
    implementation: () => Invocation<Service[Name]>["result"],
  ) => {
    const calls: Invocation<Service[Name]>["arguments"][] = [];
    const call = (...args: Invocation<Service[Name]>["arguments"]) => {
      calls.push(args);
      return implementation();
    };
    return Object.assign(call, { calls });
  };
}
