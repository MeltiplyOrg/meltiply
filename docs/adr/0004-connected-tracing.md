# 0004: Connected tracing for asynchronous publication

## Status

Accepted

## Context

A Distribution crosses a Worker request, Postgres outbox, an eager or scheduled relay, a provider publish Queue, provider HTTP, outcome persistence, and sometimes the Reply Workflow. Cloudflare native Workers tracing is enabled in the Worker configurations. Its runtime API creates invocation-local traces, but it does not currently accept an arbitrary serialized remote parent when an API request, Queue consumer, or Workflow invocation starts.

## Decision

Use W3C `traceparent` as the publication trace carrier and OpenTelemetry `follows-from` span links as the cross-invocation join. Within one invocation, application spans and Effect spans use normal native parent-child nesting. Across an asynchronous boundary, the downstream invocation has a distinct native trace ID; its first application span links back to the exact upstream native span encoded in the carrier.

At API ingress, a valid inbound `traceparent` is never discarded. The native API server span records a `follows-from` link to that upstream context, records upstream trace metadata when it differs from the native invocation trace, and propagates the exact active native API span carrier into outbox payloads. `X-Trace-ID` remains the real native trace ID, or the inbound trace ID only when native tracing is inactive.

The outbox relay creates a per-row `outbox.relay` native span, links it to the row's inherited upstream carrier, and sends that row span's carrier in the Queue message. Queue consumers and the Reply Workflow apply the same rule when they receive or re-arm work: link the serialized upstream span as `follows-from`, then propagate their own active native span downstream. Provider HTTP calls receive the current carrier in the standard `traceparent` header.

Use the Cloudflare Workers native tracing runtime as the only span pipeline. Application and Effect spans are created through the runtime `cloudflare:workers` tracing API, bindings and invocation lifecycles are instrumented by workerd, and self-host enables Miniflare native observability. The hand-written OTLP/HTTP JSON exporter and endpoint configuration are removed.

## Sampling and persistence

Managed Workers keep the existing head sampling rate of `0.1` and `persist: true`. Persisted traces support production incident review; sampling is deliberately low because publication is already metered and high-volume retries can multiply spans. Local, test, and self-host native tracing is controlled by the operator rather than by production sampling. Cloudflare Observability export destinations are intentionally not named in the repository: creating or selecting an account-level destination is an external account decision.

## Conventions and privacy

HTTP spans use OpenTelemetry semantic attribute names such as `http.request.method`, `http.response.status_code`, `http.route`, `server.address`, and `server.port`. Messaging spans use `messaging.system`, `messaging.destination.name`, `messaging.message_id`, and `messaging.operation`. Span payloads never include request or response bodies, captions, auth headers, access tokens, signed URL query material, or usernames. Attributes, status messages, and recorded exceptions pass through the shared sanitizer, which redacts credential-shaped fields and bounds strings.

Logs remain joinable across the chain through the emitted native `trace_id` and `span_id` fields and through upstream trace metadata recorded at ingress. They complement, but do not replace, the span-link chain.

## Verification

`bun run verify:trace` executes the production Effect tracer, structured logger, and outbox relay helper against a native-tracing test adapter. It verifies intra-invocation parent/child hierarchy, distinct invocation-local trace IDs, `follows-from` links to exact upstream native spans, propagation from the real per-row relay span, real active trace/span log correlation, and redaction of secrets in attributes, logs, and recorded exceptions.
