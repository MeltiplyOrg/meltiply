# 0004: Connected tracing for asynchronous publication

## Status

Accepted

## Context

A Distribution crosses a Worker request, Postgres outbox, an eager or scheduled relay, a provider publish Queue, provider HTTP, outcome persistence, and sometimes the Reply Workflow. Cloudflare native Workers tracing is enabled in the Worker configurations, but Cloudflare does not yet expose a runtime API that starts a custom span as the child of an arbitrary serialized remote parent for Queue and Workflow payloads. Without a serialized W3C carrier, every asynchronous consumer starts a disconnected trace.

## Decision

Use W3C `traceparent` as the publication trace carrier. The API validates an incoming carrier or starts a valid random trace, creates the API server span ID, and writes that carrier into the existing JSON outbox payload. The relay rotates the parent span ID for each Queue publish while retaining the trace ID and flags. Queue consumers rotate again for receive/process spans, and provider HTTP calls receive a child carrier in the standard `traceparent` header. Reply Workflow params carry the same carrier. Re-armed outbox events copy the current carrier so retries and reconciliation remain connected.

Use the Cloudflare Workers native tracing runtime as the only span pipeline. Application and Effect spans are created through the runtime `cloudflare:workers` tracing API, bindings and invocation lifecycles are instrumented by workerd, and self-host enables Miniflare native observability. The hand-written OTLP/HTTP JSON exporter and endpoint configuration are removed.

## Sampling and persistence

Managed Workers keep the existing head sampling rate of `0.1` and `persist: true`. Persisted traces support production incident review; sampling is deliberately low because publication is already metered and high-volume retries can multiply spans. Local, test, and self-host OTLP continuity spans are not sampled by the exporter because they are operator-controlled diagnostic environments. Cloudflare Observability export destinations are intentionally not named in the repository: creating or selecting an account-level destination is an external account decision.

## Conventions and privacy

HTTP spans use OpenTelemetry semantic attribute names such as `http.request.method`, `http.response.status_code`, `http.route`, `url.path`, `server.address`, and `server.port`. Messaging spans use `messaging.system`, `messaging.destination.name`, and `messaging.operation`. Span payloads never include request or response bodies, captions, auth headers, access tokens, or usernames. All manual OTLP attributes pass through the shared sanitizer, which redacts credential-shaped fields and bounds strings.

## Verification

`bun run verify:trace` executes the production Effect tracer and structured logger against a native-tracing test adapter, verifies parent/child hierarchy, real active trace/span log correlation, and asserts that secrets and personal content are redacted.
