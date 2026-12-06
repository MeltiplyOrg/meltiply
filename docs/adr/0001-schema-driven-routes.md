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

`GET /api/auth/setup-status` is not derived from a schema. It sits on the Better Auth
surface (`/api/auth`), outside the `/api/v1` routes the generator owns, and its public
policy lives in `auth-policy.ts`. `openapi.yaml` keeps its hand-written entry, and the
conformance test pins it, so the route cannot drift unnoticed.

The operator route (`POST /operator/v1/distributions/{id}/reconciliation`) and the four
flow explorer routes (`GET /api/v1/flows/*`) are validated by schemas in
`contract/operator.ts` and `contract/flows.ts` but are deliberately absent from
`routeFamilies` and `openapi.yaml`. The operator route answers only on the Cloudflare
Access host and outside `/api/v1`, and the flow explorer exists only in local and test
builds. `internal-operations.node.test.ts` fails if either appears in the public
contract. The operator operation carries its own transport rules (`base`, `strictJson`):
`application/json` only, and an 8 to 128 printable ASCII `Idempotency-Key`, unlike the
shared 1 to 200 character key that `/api/v1` mutations accept.
