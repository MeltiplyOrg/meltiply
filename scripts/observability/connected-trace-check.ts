import { createServer, type Server } from "node:http";

import { Predicate } from "effect";
import { z } from "zod";

import {
  continueTraceContext,
  exportOtlpSpan,
  formatTraceparent,
  startTraceContext,
  type OtlpSpanInput,
  type StartedTraceContext,
} from "../../packages/observability/src/index";

const attributeSchema = z.object({ key: z.string(), value: z.unknown() });
const collectedSpanSchema = z.object({
  attributes: z.array(attributeSchema).optional(),
  endTimeUnixNano: z.string().optional(),
  kind: z.number().optional(),
  name: z.string(),
  parentSpanId: z.string().optional(),
  spanId: z.string().optional(),
  startTimeUnixNano: z.string().optional(),
  traceId: z.string().optional(),
});
const otlpExportSchema = z.object({
  resourceSpans: z
    .array(
      z.object({
        scopeSpans: z
          .array(z.object({ spans: z.array(collectedSpanSchema).optional() }))
          .optional(),
      }),
    )
    .optional(),
});

type CollectedSpan = z.infer<typeof collectedSpanSchema>;
type OtlpExport = z.infer<typeof otlpExportSchema>;
type SpanTemplate = Pick<
  OtlpSpanInput,
  "attributes" | "kind" | "name" | "parentSpanId" | "service"
>;

interface TraceContexts {
  api: StartedTraceContext;
  outcomeWrite: StartedTraceContext;
  process: StartedTraceContext;
  providerHttp: StartedTraceContext;
  queueConsumer: StartedTraceContext;
  queueProducer: StartedTraceContext;
  upstream: StartedTraceContext;
  workflow: StartedTraceContext;
}

function toHex(value: string | undefined, bytes: number): string {
  if (!value) return "";
  const normalized = value.toLowerCase();
  return /^[\da-f]+$/.test(normalized) && normalized.length === bytes * 2
    ? normalized
    : Buffer.from(value, "base64")
        .toString("hex")
        .padStart(bytes * 2, "0");
}

function flatten(body: OtlpExport): CollectedSpan[] {
  return (body.resourceSpans ?? []).flatMap((resource) =>
    (resource.scopeSpans ?? []).flatMap((scope) => scope.spans ?? []),
  );
}

async function collector(server: Server): Promise<{
  close: () => Promise<void>;
  endpoint: string;
  raw: () => string;
  spans: CollectedSpan[];
}> {
  const spans: CollectedSpan[] = [];
  const rawBodies: string[] = [];
  server.on("request", (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      rawBodies.push(raw);
      spans.push(...flatten(otlpExportSchema.parse(JSON.parse(raw))));
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || Predicate.isString(address)) throw new Error("collector did not bind");
  return {
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
    endpoint: `http://127.0.0.1:${address.port}/v1/traces`,
    raw: () => rawBodies.join("\n"),
    spans,
  };
}

function traceContexts(): TraceContexts {
  const upstream = startTraceContext(null);
  const api = continueTraceContext(formatTraceparent(upstream));
  const queueProducer = continueTraceContext(formatTraceparent(api));
  const queueConsumer = continueTraceContext(formatTraceparent(queueProducer));
  const process = continueTraceContext(formatTraceparent(queueConsumer));
  return {
    api,
    outcomeWrite: continueTraceContext(formatTraceparent(process)),
    process,
    providerHttp: continueTraceContext(formatTraceparent(process)),
    queueConsumer,
    queueProducer,
    upstream,
    workflow: continueTraceContext(formatTraceparent(process)),
  };
}

function automationTemplate(
  attributes: NonNullable<SpanTemplate["attributes"]>,
  name: string,
  parentSpanId: string,
): SpanTemplate {
  return { attributes, kind: 1, name, parentSpanId, service: "automation" };
}

function ingressTemplates(contexts: TraceContexts): [StartedTraceContext, SpanTemplate][] {
  const httpRoute = "/api/v1/posts/:postId/schedule";
  return [
    [contexts.upstream, { kind: 2, name: "upstream client", service: "client" }],
    [
      contexts.api,
      {
        attributes: {
          "http.request.method": "POST",
          "http.response.status_code": 200,
          "http.route": httpRoute,
          "url.path": "/api/v1/posts/post_123/schedule",
        },
        kind: 2,
        name: `POST ${httpRoute}`,
        parentSpanId: contexts.upstream.spanId,
        service: "api",
      },
    ],
    [
      contexts.queueProducer,
      {
        attributes: {
          "messaging.destination.name": "distribution.publish.requested",
          "messaging.operation": "publish",
          "messaging.system": "cloudflare_queues",
        },
        kind: 4,
        name: "outbox.publish distribution.publish.requested",
        parentSpanId: contexts.api.spanId,
        service: "automation",
      },
    ],
    [
      contexts.queueConsumer,
      {
        attributes: {
          "messaging.destination.name": "meltiply-publish-facebook",
          "messaging.operation": "receive",
          "messaging.system": "cloudflare_queues",
        },
        kind: 5,
        name: "queue.consume meltiply-publish-facebook",
        parentSpanId: contexts.queueProducer.spanId,
        service: "automation",
      },
    ],
  ];
}

function processingTemplates(contexts: TraceContexts): [StartedTraceContext, SpanTemplate][] {
  return [
    [
      contexts.process,
      automationTemplate(
        {
          "messaging.operation": "process",
          "meltiply.outbox.topic": "distribution.publish.requested",
        },
        "distribution.process distribution.publish.requested",
        contexts.queueConsumer.spanId,
      ),
    ],
    [
      contexts.providerHttp,
      {
        attributes: {
          authorization: "Bearer provider-secret-shipproof",
          "http.request.method": "POST",
          "http.response.status_code": 200,
          "server.address": "graph.facebook.com",
          "server.port": 443,
          "url.path": "/v23.0/me/photos",
          caption: "a personal caption that must not ship",
        },
        kind: 3,
        name: "provider.http POST",
        parentSpanId: contexts.process.spanId,
        service: "provider",
      },
    ],
    [
      contexts.outcomeWrite,
      automationTemplate(
        { "meltiply.distribution.operation": "publish", "meltiply.provider": "facebook" },
        "distribution.outcome.write",
        contexts.process.spanId,
      ),
    ],
    [
      contexts.workflow,
      automationTemplate(
        { "meltiply.workflow": "reply", "meltiply.outbox.topic": "comment.reply.requested" },
        "reply.workflow",
        contexts.process.spanId,
      ),
    ],
  ];
}

function spanTemplates(contexts: TraceContexts): [StartedTraceContext, SpanTemplate][] {
  return [...ingressTemplates(contexts), ...processingTemplates(contexts)];
}

async function emitConnectedTrace(endpoint: string): Promise<string> {
  const env = { ENVIRONMENT: "test", OTLP_TRACES_ENDPOINT: endpoint };
  const contexts = traceContexts();
  const now = Date.now();
  const entries = spanTemplates(contexts);
  for (const [index, [span, template]] of entries.entries()) {
    await exportOtlpSpan(env, {
      ...template,
      endTimeMs: now + index * 10 + 8,
      spanId: span.spanId,
      startTimeMs: now + index * 10,
      status: "ok",
      traceFlags: span.traceFlags,
      traceId: span.traceId,
    });
  }
  return contexts.api.traceId;
}

function traceTopologyFailures(spans: readonly CollectedSpan[]): string[] {
  const byName = new Map(spans.map((span) => [span.name, span]));
  return [
    ["POST /api/v1/posts/:postId/schedule", "upstream client"],
    ["outbox.publish distribution.publish.requested", "POST /api/v1/posts/:postId/schedule"],
    ["queue.consume meltiply-publish-facebook", "outbox.publish distribution.publish.requested"],
    [
      "distribution.process distribution.publish.requested",
      "queue.consume meltiply-publish-facebook",
    ],
    ["provider.http POST", "distribution.process distribution.publish.requested"],
    ["distribution.outcome.write", "distribution.process distribution.publish.requested"],
    ["reply.workflow", "distribution.process distribution.publish.requested"],
  ].flatMap(([child, parent]) => {
    const childSpan = byName.get(child);
    const parentSpan = byName.get(parent);
    if (!childSpan || !parentSpan) return [];
    return childSpan.parentSpanId === parentSpan.spanId ? [] : [`${child} parent is not ${parent}`];
  });
}

function assertConnectedTrace(
  spans: readonly CollectedSpan[],
  raw: string,
  expectedTraceId: string,
): string[] {
  const names = spans.map((span) => span.name);
  const ids = new Set(spans.map((span) => span.spanId));
  const failures: string[] = traceTopologyFailures(spans);
  if (spans.length !== 8) failures.push(`expected 8 spans, received ${spans.length}`);
  if (!spans.every((span) => span.traceId === expectedTraceId)) {
    failures.push("not every span shares the API trace ID");
  }
  for (const span of spans) {
    if (span.parentSpanId && !ids.has(span.parentSpanId)) {
      failures.push(`${span.name} has unresolved parent ${span.parentSpanId}`);
    }
  }
  for (const required of [
    "POST /api/v1/posts/:postId/schedule",
    "outbox.publish distribution.publish.requested",
    "queue.consume meltiply-publish-facebook",
    "distribution.process distribution.publish.requested",
    "provider.http POST",
    "distribution.outcome.write",
    "reply.workflow",
  ]) {
    if (!names.includes(required)) failures.push(`missing span ${required}`);
  }
  for (const forbidden of ["provider-secret-shipproof", "a personal caption that must not ship"]) {
    if (raw.includes(forbidden)) failures.push(`unsanitized content leaked: ${forbidden}`);
  }
  if (!raw.includes("[REDACTED]")) failures.push("redaction marker missing");
  return failures;
}

const server = createServer();
const sink = await collector(server);
try {
  const expectedTraceId = await emitConnectedTrace(sink.endpoint);
  await new Promise((resolve) => {
    setTimeout(resolve, 100);
  });
  const spans = sink.spans.map((span) => ({
    ...span,
    spanId: toHex(span.spanId, 8),
    parentSpanId: toHex(span.parentSpanId, 8),
    traceId: toHex(span.traceId, 16),
  }));
  const failures = assertConnectedTrace(spans, sink.raw(), expectedTraceId);
  if (failures.length > 0) {
    throw new Error(`connected trace proof failed:\n- ${failures.join("\n- ")}`);
  }
  console.log(
    JSON.stringify({
      event: "connected_trace_verified",
      spans: spans.map((span) => span.name),
      trace_id: expectedTraceId,
    }),
  );
} finally {
  await sink.close();
}
