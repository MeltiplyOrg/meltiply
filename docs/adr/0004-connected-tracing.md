# 0004: Connected tracing for asynchronous publication

## Status

Accepted

## Context

A Distribution crosses a Worker request, Postgres outbox, an eager or scheduled relay, a provider publish Queue, provider HTTP, outcome persistence, and sometimes the Reply Workflow. Cloudflare native Workers tracing is enabled in the Worker configurations, but Cloudflare does not yet expose a runtime API that starts a custom span as the child of an arbitrary serialized remote parent for Queue and Workflow payloads. Without a serialized W3C carrier, every asynchronous consumer starts a disconnected trace.

## Decision

Use W3C `traceparent` as the publication trace carrier. The API validates an incoming carrier or starts a valid random trace, creates the API server span ID, and writes that carrier into the existing JSON outbox payload. The relay rotates the parent span ID for each Queue publish while retaining the trace ID and flags. Queue consumers rotate again for receive/process spans, and provider HTTP calls receive a child carrier in the standard `traceparent` header. Reply Workflow params carry the same carrier. Re-armed outbox events copy the current carrier so retries and reconciliation remain connected.

Keep the existing hand-written OTLP/HTTP JSON exporter as the local, test, and self-host continuity bridge until issue #161 removes or replaces it. Native Workers tracing remains enabled for platform lifecycle and binding spans. The exporter endpoint defaults to `http://127.0.0.1:4318/v1/traces` and can be overridden with `OTLP_TRACES_ENDPOINT`; self-host points at its local Tempo profile.

## Sampling and persistence

Managed Workers keep the existing head sampling rate of `0.1` and `persist: true`. Persisted traces support production incident review; sampling is deliberately low because publication is already metered and high-volume retries can multiply spans. Local, test, and self-host OTLP continuity spans are not sampled by the exporter because they are operator-controlled diagnostic environments. Cloudflare Observability export destinations are intentionally not named in the repository: creating or selecting an account-level destination is an external account decision.

## Conventions and privacy

HTTP spans use OpenTelemetry semantic attribute names such as `http.request.method`, `http.response.status_code`, `http.route`, `url.path`, `server.address`, and `server.port`. Messaging spans use `messaging.system`, `messaging.destination.name`, and `messaging.operation`. Span payloads never include request or response bodies, captions, auth headers, access tokens, or usernames. All manual OTLP attributes pass through the shared sanitizer, which redacts credential-shaped fields and bounds strings.

## Verification

`bun run verify:trace` starts a hermetic OTLP/HTTP JSON collector, emits the API → outbox → Queue → provider → outcome and Reply Workflow hop sequence through the production OTLP encoding path, verifies one trace ID and resolved parent IDs, and asserts that secrets and personal content are redacted.
