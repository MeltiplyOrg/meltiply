# Schema-driven API routes

A route family has one source for request validation, handler types, and its part of
the OpenAPI contract: Zod schemas and operation definitions in
`workers/api/src/contract/`.

## Decision

`@hono/zod-openapi` generates OpenAPI from those definitions at development time. It
is a development dependency: the API Worker validates with Zod itself and does not
import the library, its `OpenAPIHono` router, or its request validators.

| Evidence, as a runtime import over Zod and Hono | `@hono/zod-openapi` 1.6                    | chanfana 3.7                         |
| ----------------------------------------------- | ------------------------------------------ | ------------------------------------ |
| Added bundle size, minified gzip                | 11 kB                                      | 26 kB                                |
| Added module load time in Node                  | 3 ms                                       | 7 ms                                 |
| Zod 4                                           | Supported                                  | Supported                            |
| OpenAPI 3.1                                     | Type arrays for nullable, named components | Same underlying generator            |
| Invalid request, default behavior               | 415, or plain-text 400                     | `{success, errors, result}` envelope |
| Handler shape                                   | Plain definitions; generator usable alone  | Class per endpoint                   |

Neither library's request handling matches the published envelope or the existing
content-type-agnostic, size-bounded body reader, so the choice rests on using a
generator without a runtime. As adopted, the library adds nothing to the Worker; the
Brand Profile schemas and descriptions add about 3 kB gzip to the deployed bundle
and about 8 ms of module load in Node.
Zod's own `z.toJSONSchema` was not used: it renders some nullable fields as `anyOf`
and builds no operations.

## Contract

`openapi.yaml` stays committed and reviewed.
`bun run --cwd workers/api openapi-routes check`, part of `contract:check`, fails when
a family's paths, component schemas, or path parameters differ from its definitions.
`bun run contract:generate` rewrites the differing nodes and regenerates the client.
Changing the specification still needs the approval [STATE.md](../STATE.md) requires.

## Migrate a route family

[Brand Profiles](../../workers/api/src/contract/brand-profiles.ts) is the reference.

1. Pin the family's current error bytes in a test before changing it, as
   [the Brand Profile test](../../workers/api/test/brand-profile-http.node.test.ts)
   does.
2. Define schemas and operations in `contract/<family>.ts`, and add the family to
   [`contract/families.ts`](../../workers/api/src/contract/families.ts).
   - Each schema issue message is the public error message. The first issue wins, so
     object key order is the validation order.
   - `.meta({ id })` names a component. Descriptions and formats are `.meta` values.
   - A body is a strict object; unknown keys are rejected before its fields.
3. Register handlers with `registerQuery` or `registerMutation`. A handler receives
   parsed input and returns the response value, so a shape change fails the
   type-check. Derive domain types with `z.output`.
4. Delete the family's handwritten validators and run `bun run contract:check`.
   Generation must reproduce the committed specification; report a difference the
   schemas cannot express instead of editing the specification.

The seam covers snake_case path parameters, JSON object bodies, one success status,
idempotent mutations, and the `X-Workspace-ID` header. A family needing more, such
as query parameters, empty or binary responses, or public operations, extends
`operation.ts`, `register.ts`, and the generator together. Replace a shared
component, such as an error response, only once every family using it is migrated.
