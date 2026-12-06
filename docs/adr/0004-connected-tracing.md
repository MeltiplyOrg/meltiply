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

## Amendment: #161 native tracing cutover

Cloudflare's native tracing API creates invocation-local traces and currently does not accept an arbitrary serialized remote parent when a Worker, Queue consumer, or Workflow invocation starts. The #161 cutover therefore does **not** claim that one W3C trace ID is reused unchanged across asynchronous invocations.

The honest topology is:

- Within one invocation, application spans and Effect spans use native parent-child nesting.
- At API ingress, a valid inbound `traceparent` is never discarded: the native API server span records an OpenTelemetry `follows-from` span link to that upstream context, plus upstream trace metadata when it differs from the native invocation trace. The API propagates the exact active native API span `traceparent` into outbox payloads; `X-Trace-ID` remains the real native trace ID.
- At each asynchronous boundary (outbox relay, Queue consumer, provider HTTP, and Reply Workflow), the serialized W3C `traceparent` identifies the exact upstream native span. Consumers attach it as an OpenTelemetry `follows-from` span link on their invocation-local native span and propagate their own active native span downstream when work is re-armed or sent onward.
- Logs remain joinable across the chain through the emitted native `trace_id` and `span_id` fields and through the upstream trace metadata carried at ingress.

This is a deliberate cross-invocation semantic change from the retired synthetic OTLP bridge: distinct native traces are connected by specification-compliant span links rather than falsely claiming remote parent-child nesting that Cloudflare cannot currently construct.
