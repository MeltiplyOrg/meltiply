# Schema-driven API routes

A route family has one source for request validation, handler types, and its part of
the OpenAPI contract: Zod schemas and operation definitions in
`workers/api/src/contract/`. [Brand Profiles](../../workers/api/src/contract/brand-profiles.ts)
is the reference family.

## Decision

Zod validates requests at runtime. `@hono/zod-openapi` generates OpenAPI from the same
definitions at development time. It is a development dependency: the API Worker does
not import the library, its `OpenAPIHono` router, or its request validators.

Zod is the validator because the Worker and the repository scripts already use it, and
the pilot issue requires it. Effect `Schema` was not evaluated. Zod's own
`z.toJSONSchema` was not used: it renders some nullable fields as `anyOf` and builds no
operations.

Two generators were compared, each imported as a runtime dependency over Zod and Hono:

| Evidence                          | `@hono/zod-openapi` 1.6                    | chanfana 3.7                         |
| --------------------------------- | ------------------------------------------ | ------------------------------------ |
| Added bundle size, minified gzip  | 11 kB                                      | 26 kB                                |
| Added module load time in Node    | 3 ms                                       | 7 ms                                 |
| Zod 4                             | Supported                                  | Supported                            |
| OpenAPI 3.1                       | Type arrays for nullable, named components | Same underlying generator            |
| Invalid request, default behavior | 415, or plain-text 400                     | `{success, errors, result}` envelope |
| Handler shape                     | Plain definitions; generator usable alone  | Class per endpoint                   |

Neither library's request handling matches the published error envelope or the existing
content-type-agnostic, size-bounded body reader, so the choice rests on using a
generator without a runtime. As adopted, the library adds nothing to the Worker. The
Brand Profile schemas and descriptions add about 3 kB gzip to the deployed bundle and
about 8 ms of module load in Node.

## Contract

`openapi.yaml` stays committed and reviewed. `bun run --cwd workers/api openapi-routes
check`, part of `contract:check`, fails when a family's paths, component schemas, or path
parameters differ from its definitions. `bun run contract:generate` rewrites the
differing nodes and regenerates the client; review that diff like any specification
change, which needs the user's approval per `CLAUDE.md`.

## Seam limits

- Each schema issue message is the public error message. The first issue wins, so
  object key order is the validation order.
- A body is a strict object; unknown keys are rejected before its fields.
- String limits are enforced in UTF-16 units, while OpenAPI `maxLength` counts code
  points.

The seam covers snake_case path parameters, JSON object bodies, one success status,
idempotent mutations, and the `X-Workspace-ID` header. A family needing more, such as
query parameters, empty or binary responses, or public operations, extends
`operation.ts`, `register.ts`, and the generator together. Replace a shared component,
such as an error response, only once every family using it is migrated.

## Documented exceptions

1. **Better Auth surface (`ALL /api/auth/*`, including `GET /api/auth/setup-status`):**
   `GET /api/auth/setup-status` is not derived from a schema. It sits on the Better Auth
   surface (`app.all("/api/auth/*", ...)` in `workers/api/src/app.ts`), outside the `/api/v1`
   routes the generator owns, and its public policy lives in `auth-policy.ts`. `openapi.yaml`
   keeps its hand-written entry, the conformance test pins it, and `openapi-routes check`
   verifies it remains present.

2. **Parameterless infrastructure and session-introspection endpoints (`GET /api/v1/health`,
   `GET /api/v1/ready`, `GET /api/v1/users/me`):** Registered directly in
   `workers/api/src/app.ts` because they accept no path, query, or body input (`c.req.*`
   input parsing is still forbidden). Their response schemas remain pinned in `openapi.yaml`
   and are verified by `openapi-routes check` (`missingOpenApiOperations`) and the worker
   contract tests.

3. **Signed binary media streaming proxy (`GET /api/v1/provider-media/*`):** Registered
   directly in `workers/api/src/routes/assets.ts` to stream R2 bytes via HMAC-signed URLs
   (`expires` and `signature` query parameters). Excluded from public `openapi.yaml` and the
   JSON schema seam so binary streaming stays direct; both the lint rule and
   `openapi-routes check` exempt only that exact `GET` route.

4. **Internal schema-validated routes (`POST /operator/v1/distributions/{id}/reconciliation`
   and `GET /api/v1/flows/{graph,runs,runs/{runId},runs/{runId}/steps}`):** Validated by
   schemas in `contract/operator.ts` and `contract/flows.ts` via `registerMutation` /
   `registerQuery`, but deliberately absent from `routeFamilies` and `openapi.yaml`. The
   operator route answers only on the Cloudflare Access host and outside `/api/v1`, and the
   flow explorer exists only in local and test builds. `internal-operations.node.test.ts` fails
   if either appears in the public contract, and `openapi-routes check` exempts only those
   exact five method+path operations. The operator operation carries its own transport rules
   (`base`, `strictJson`): `application/json` only, and an 8 to 128 printable ASCII
   `Idempotency-Key`, unlike the shared 1 to 200 character key that `/api/v1` mutations
   accept.
