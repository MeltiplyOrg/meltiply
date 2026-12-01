import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import nodemailer from "nodemailer";
import { z } from "zod";
import { JobStore } from "./jobs.mjs";
import { SELFHOST_R2_S3_PATH_PREFIX, rewriteAndSignR2S3Request } from "./r2-s3-proxy.mjs";
import { startControl } from "./control.mjs";
import { reportingBindings } from "./reporting.mjs";

const root = resolve(import.meta.dirname, "../..");
const dist = resolve(root, "dist/selfhost");
const metadata = JSON.parse(await readFile(resolve(dist, "metadata.json"), "utf8"));
const imageReporting = JSON.parse(await readFile(resolve(dist, "reporting.json"), "utf8"));
const objectStorageProvider = z
  .enum(["r2", "s3"])
  .parse(process.env.OBJECT_STORAGE_PROVIDER || "r2");
const optionalEmail = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.email().optional(),
);
const optionalUrl = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.url().optional(),
);
const config = z
  .object({
    SELFHOST_DATA: z.string().default("/data"),
    APP_URL: z.url(),
    SELFHOST_DB_SYSTEM_PASSWORD: z.string().min(32),
    SELFHOST_DB_AUTHENTICATED_PASSWORD: z.string().min(32),
    BETTER_AUTH_SECRET: z.string().min(32),
    AUTH_SETUP_SECRET: z.string().min(32),
    TOKEN_ENCRYPTION_KEY: z.string().min(32),
    SELFHOST_OPERATOR_SECRET: z.string().min(32),
    PROCESSOR_JOB_TOKEN: z.string().min(32),
    MAIL_FROM_ADDRESS: optionalEmail,
    SELFHOST_SMTP_URL: optionalUrl,
    SELFHOST_REQUIRE_EMAIL_VERIFICATION: z.enum(["true", "false"]).optional(),
  })
  .parse(process.env);
const r2Credentials =
  objectStorageProvider === "r2"
    ? z
        .object({
          R2_ACCESS_KEY_ID: z.string().min(16),
          R2_SECRET_ACCESS_KEY: z.string().min(32),
        })
        .parse(process.env)
    : null;
await mkdir(config.SELFHOST_DATA, { recursive: true, mode: 0o700 });
const queuePolicies = JSON.parse(await readFile(resolve(dist, "queues.json"), "utf8"));
const queues = { ...queuePolicies };
for (const [name, policy] of Object.entries(queuePolicies))
  queues[policy.deadLetterQueue] = { deadLetter: true, source: name };
for (const name of ["schedule-hourly", "schedule-daily"]) {
  queues[name] = {
    maxBatchSize: 1,
    maxRetries: 10,
    retryDelay: 60,
    deadLetterQueue: `${name}-dlq`,
  };
  queues[`${name}-dlq`] = { deadLetter: true, source: name };
}
const jobs = new JobStore(resolve(config.SELFHOST_DATA, "jobs.sqlite"), queues);
const mailConfigured =
  config.MAIL_FROM_ADDRESS !== undefined && config.SELFHOST_SMTP_URL !== undefined;
const requireEmailVerification = config.SELFHOST_REQUIRE_EMAIL_VERIFICATION
  ? config.SELFHOST_REQUIRE_EMAIL_VERIFICATION === "true"
  : mailConfigured;
if (requireEmailVerification && !mailConfigured) {
  throw new TypeError(
    "SELFHOST_REQUIRE_EMAIL_VERIFICATION=true requires MAIL_FROM_ADDRESS and SELFHOST_SMTP_URL",
  );
}
const mail = mailConfigured ? nodemailer.createTransport(config.SELFHOST_SMTP_URL) : undefined;
if (mail) await mail.verify();
if (!mailConfigured) {
  console.log(
    JSON.stringify({
      event: "selfhost_mail_unconfigured",
      email_verification: requireEmailVerification ? "required" : "disabled",
    }),
  );
}
const address = z.union([
  z.email(),
  z.object({ email: z.email(), name: z.string().max(200).optional() }),
]);
const mailSchema = z
  .object({
    from: address,
    to: z.union([address, z.array(address).min(1).max(50)]),
    subject: z.string().max(1000),
    text: z.string().max(1000000),
    html: z.string().max(1000000),
  })
  .strict();
const enqueueSchema = z
  .object({ queue: z.string(), messages: z.array(z.unknown()).max(100) })
  .strict();

async function host(request) {
  try {
    const path = new URL(request.url).pathname;
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const body = await request.text();
    if (Buffer.byteLength(body) > 2100000) return new Response(null, { status: 413 });
    const payload = JSON.parse(body);
    if (path === "/queue") {
      const batch = enqueueSchema.parse(payload);
      jobs.enqueue(batch.queue, batch.messages);
      return Response.json({ committed: true });
    }
    if (path === "/mail") {
      if (!mail) return new Response(null, { status: 503 });
      const message = mailSchema.parse(payload);
      const from = typeof message.from === "string" ? message.from : message.from.email;
      if (from !== config.MAIL_FROM_ADDRESS) return new Response(null, { status: 403 });
      const smtpAddress = (value) =>
        typeof value === "string" ? value : { address: value.email, name: value.name ?? "" };
      const receipt = await mail.sendMail({
        ...message,
        from: smtpAddress(message.from),
        to: Array.isArray(message.to) ? message.to.map(smtpAddress) : smtpAddress(message.to),
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      if (receipt.rejected?.length || !receipt.messageId)
        throw new Error("SMTP recipient rejected");
      return Response.json({ messageId: receipt.messageId });
    }
    return new Response(null, { status: 404 });
  } catch {
    console.error(JSON.stringify({ event: "selfhost_binding_failed" }));
    return new Response(null, { status: 503 });
  }
}

const bindings = {
  ENVIRONMENT: "selfhost",
  DATABASE_POOL_MODE: "request",
  VERSION: process.env.VERSION || "selfhost",
  APP_URL: new URL(config.APP_URL).origin,
  BETTER_AUTH_JWKS_URL: "http://127.0.0.1:8080/api/auth/jwks",
  OPERATOR_HOSTNAME: new URL(config.APP_URL).hostname,
  BETTER_AUTH_SECRET: config.BETTER_AUTH_SECRET,
  AUTH_SETUP_SECRET: config.AUTH_SETUP_SECRET,
  TOKEN_ENCRYPTION_KEY: config.TOKEN_ENCRYPTION_KEY,
  SELFHOST_OPERATOR_SECRET: config.SELFHOST_OPERATOR_SECRET,
  PROCESSOR_JOB_TOKEN: config.PROCESSOR_JOB_TOKEN,
  ...(r2Credentials ?? {}),
  R2_ACCOUNT_ID: "selfhost",
  R2_BUCKET_NAME: "meltiply-assets",
  R2_ENDPOINT: new URL(config.APP_URL).origin,
  R2_ENDPOINT_PATH_PREFIX: SELFHOST_R2_S3_PATH_PREFIX,
  ...(mailConfigured
    ? {
        MAIL_FROM_ADDRESS: config.MAIL_FROM_ADDRESS,
        MAIL_FROM_NAME: process.env.MAIL_FROM_NAME || "Meltiply",
      }
    : {}),
  REQUIRE_EMAIL_VERIFICATION: requireEmailVerification ? "true" : "false",
};
for (const name of [
  "FACEBOOK_CLIENT_ID",
  "FACEBOOK_CLIENT_SECRET",
  "FACEBOOK_LIVE_ACCEPTED",
  "INSTAGRAM_CLIENT_ID",
  "INSTAGRAM_CLIENT_SECRET",
  "INSTAGRAM_LIVE_ACCEPTED",
  "INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED",
  "THREADS_CLIENT_ID",
  "THREADS_CLIENT_SECRET",
  "THREADS_LIVE_ACCEPTED",
  "THREADS_ENGAGEMENT_LIVE_ACCEPTED",
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "TIKTOK_LIVE_ACCEPTED",
  "TIKTOK_MEDIA_URL_PREFIX",
  "YOUTUBE_SHORTS_CLIENT_ID",
  "YOUTUBE_SHORTS_CLIENT_SECRET",
  "YOUTUBE_LIVE_ACCEPTED",
  "TOKEN_ENCRYPTION_KEYRING",
  "POLAR_ACCESS_TOKEN",
  "POLAR_WEBHOOK_SECRET",
  "POLAR_ENV",
  "LOG_SAMPLE_RATE",
  "RECURRING_COMMENTS_ENABLED",
  "PUBLISH_BATCH_CONCURRENCY",
  "REPORTING_FORCED_OFF",
]) {
  if (process.env[name]) bindings[name] = process.env[name];
}
Object.assign(bindings, reportingBindings(imageReporting, process.env));
bindings.DEPLOYMENT_CATEGORY = "selfhosted";

if (objectStorageProvider === "s3") {
  z.object({
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ENDPOINT: z.url(),
    S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
  }).parse(process.env);
}
bindings.OBJECT_STORAGE_PROVIDER = objectStorageProvider;
for (const name of [
  "S3_ACCESS_KEY_ID",
  "S3_BUCKET",
  "S3_ENDPOINT",
  "S3_FORCE_PATH_STYLE",
  "S3_REGION",
  "S3_SECRET_ACCESS_KEY",
]) {
  if (process.env[name]) bindings[name] = process.env[name];
}
const bundledR2 = r2Credentials
  ? {
      ASSETS: {
        id: "meltiply-assets",
        s3Credentials: {
          accessKeyId: r2Credentials.R2_ACCESS_KEY_ID,
          secretAccessKey: r2Credentials.R2_SECRET_ACCESS_KEY,
        },
      },
    }
  : null;
function databaseUrl(role, password) {
  const url = new URL("postgresql://postgres:5432/meltiply");
  url.username = role;
  url.password = password;
  return url.href;
}
function diagnosticBindings() {
  const granted = {};
  for (const name of [
    "ENVIRONMENT",
    "OBJECT_STORAGE_PROVIDER",
    "R2_ACCESS_KEY_ID",
    "R2_ACCOUNT_ID",
    "R2_BUCKET_NAME",
    "R2_ENDPOINT",
    "R2_ENDPOINT_PATH_PREFIX",
    "R2_SECRET_ACCESS_KEY",
    "S3_ACCESS_KEY_ID",
    "S3_BUCKET",
    "S3_ENDPOINT",
    "S3_FORCE_PATH_STYLE",
    "S3_REGION",
    "S3_SECRET_ACCESS_KEY",
    "VERSION",
  ]) {
    if (bindings[name]) granted[name] = bindings[name];
  }
  return granted;
}

function workerBindings(name) {
  if (name === "api") return bindings;
  if (name === "automation") {
    return r2Credentials ? { ...bindings, R2_ENDPOINT: "http://127.0.0.1:8080" } : bindings;
  }
  if (name === "diagnostics") return diagnosticBindings();
  return { ENVIRONMENT: bindings.ENVIRONMENT, VERSION: bindings.VERSION };
}

function worker(name) {
  const built = metadata[name];
  return {
    name,
    modules: true,
    scriptPath: resolve(dist, name, built.entry),
    compatibilityDate: built.compatibilityDate,
    compatibilityFlags: built.compatibilityFlags,
    bindings: workerBindings(name),
  };
}
const proxySecret = randomBytes(32).toString("hex");
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    cf: {},
    logRequests: false,
    telemetry: { enabled: false },
    resourcePersistencePath: resolve(config.SELFHOST_DATA, "resources"),
    unsafeLocalExplorer: false,
    unsafeProxySharedSecret: proxySecret,
    workers: [
      {
        ...worker("frontend"),
        // Miniflare's loopback entry validates Host and Origin against fetch triggers.
        routes: [`${new URL(config.APP_URL).hostname}/__selfhost_origin_allow__/*`],
        serviceBindings: { API: "api" },
        assets: {
          directory: resolve(dist, "app"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
      },
      {
        ...worker("api"),
        ...(bundledR2 ? { r2Buckets: bundledR2 } : {}),
        hyperdrives: {
          DB_SYSTEM: databaseUrl("meltiply_system", config.SELFHOST_DB_SYSTEM_PASSWORD),
          DB_AUTHENTICATED: databaseUrl("meltiply_rls", config.SELFHOST_DB_AUTHENTICATED_PASSWORD),
        },
        durableObjects: {
          OAUTH_STATE: { className: "OAuthStateCoordinator", scriptName: "state", useSQLite: true },
        },
        serviceBindings: {
          AUTOMATION: "automation",
          ...(mailConfigured ? { MAIL: { name: "bindings", entrypoint: "MailSender" } } : {}),
        },
      },
      {
        ...worker("automation"),
        ...(bundledR2 ? { r2Buckets: bundledR2 } : {}),
        hyperdrives: {
          DB_SYSTEM: databaseUrl("meltiply_system", config.SELFHOST_DB_SYSTEM_PASSWORD),
        },
        durableObjects: {
          MEDIA_PROCESSOR: { className: "MediaProcessorContainer", useSQLite: true },
        },
        workflows: {
          REPLY_WORKFLOW: { name: "meltiply-reply-selfhost", className: "ReplyWorkflow" },
        },
        serviceBindings: Object.fromEntries(
          Object.entries(queuePolicies).map(([queue, policy]) => [
            policy.binding,
            { name: "bindings", entrypoint: "QueueProducer", props: { queue } },
          ]),
        ),
      },
      {
        ...worker("state"),
        durableObjects: { OAUTH_STATE: { className: "OAuthStateCoordinator", useSQLite: true } },
      },
      { ...worker("bindings"), bindings: {}, serviceBindings: { HOST: host } },
      {
        ...worker("diagnostics"),
        ...(bundledR2 ? { r2Buckets: bundledR2 } : {}),
        durableObjects: {
          OAUTH_STATE: { className: "OAuthStateCoordinator", scriptName: "state", useSQLite: true },
        },
        workflows: {
          REPLY_WORKFLOW: {
            name: "meltiply-reply-selfhost",
            className: "ReplyWorkflow",
            scriptName: "automation",
          },
        },
      },
    ],
  }),
);
await runtime.ready;
const frontend = await runtime.getWorker("frontend");
const api = await runtime.getWorker("api");
const automation = await runtime.getWorker("automation");
const control = await startControl(
  runtime,
  jobs,
  queuePolicies,
  config.SELFHOST_OPERATOR_SECRET,
  databaseUrl("meltiply_system", config.SELFHOST_DB_SYSTEM_PASSWORD),
);
let stopping = false;

async function dispatch() {
  while (!stopping) {
    jobs.schedule("schedule-hourly", 3600000, "0 * * * *");
    jobs.schedule("schedule-daily", 86400000, "0 0 * * *");
    for (const name of Object.keys(queues)) {
      if (stopping) break;
      const rows = jobs.claim(name);
      if (!rows.length) continue;
      let result;
      try {
        const command = name.startsWith("schedule-")
          ? { action: "schedule", ...rows[0].body }
          : { action: "deliver", queue: name, rows, metrics: jobs.metrics(name) };
        const response = await automation.fetch("http://automation/internal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(command),
        });
        if (!response.ok) throw new Error("Internal dispatch failed");
        result = await response.json();
      } catch {
        console.error(JSON.stringify({ event: "selfhost_dispatch_failed", queue: name }));
        result = { outcome: "exception" };
      }
      jobs.settle(name, rows, result);
    }
    await delay(250);
  }
}

async function proxyRequest(incoming, outgoing) {
  try {
    const appOrigin = new URL(config.APP_URL).origin;
    const incomingHost = typeof incoming.headers.host === "string" ? incoming.headers.host : "";
    const remoteAddress = incoming.socket.remoteAddress ?? "";
    const isLoopbackClient =
      remoteAddress === "127.0.0.1" ||
      remoteAddress === "::1" ||
      remoteAddress === "::ffff:127.0.0.1";
    const isLoopbackR2S3 =
      isLoopbackClient &&
      incomingHost === "127.0.0.1:8080" &&
      (incoming.url ?? "").startsWith(`${SELFHOST_R2_S3_PATH_PREFIX}/`);
    const origin = isLoopbackR2S3 ? "http://127.0.0.1:8080" : appOrigin;
    const url = new URL(incoming.url ?? "/", origin);
    if (url.origin !== origin) {
      outgoing.writeHead(400).end();
      return;
    }
    if (url.pathname.startsWith("/cdn-cgi/")) {
      outgoing.writeHead(404).end();
      return;
    }
    const isR2S3Request = url.pathname.startsWith(`${SELFHOST_R2_S3_PATH_PREFIX}/`);
    if (isR2S3Request && !r2Credentials) {
      outgoing.writeHead(404).end();
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (
        value !== undefined &&
        !name.startsWith("mf-") &&
        ![
          "host",
          "connection",
          "transfer-encoding",
          "forwarded",
          "x-forwarded-for",
          "x-forwarded-host",
          "x-forwarded-proto",
          "cf-connecting-ip",
        ].includes(name)
      )
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    headers.set("cf-connecting-ip", incoming.socket.remoteAddress || "unknown");
    // SigV4 signs the public authority.
    headers.set("host", url.host);
    const rewrittenR2Request = isR2S3Request
      ? rewriteAndSignR2S3Request({
          accessKeyId: r2Credentials.R2_ACCESS_KEY_ID,
          headers,
          method: incoming.method ?? "GET",
          proxySecret,
          secretAccessKey: r2Credentials.R2_SECRET_ACCESS_KEY,
          url,
        })
      : undefined;
    if (rewrittenR2Request && !rewrittenR2Request.ok) {
      if (rewrittenR2Request.status === 403) {
        outgoing
          .writeHead(403, { "content-type": "application/xml" })
          .end("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>");
      } else {
        outgoing.writeHead(rewrittenR2Request.status).end();
      }
      return;
    }
    const controller = new AbortController();
    incoming.on("aborted", () => controller.abort());
    outgoing.on("close", () => {
      if (!outgoing.writableFinished) controller.abort();
    });
    const init = {
      method: incoming.method,
      headers: rewrittenR2Request ? rewrittenR2Request.headers : headers,
      signal: controller.signal,
      redirect: "manual",
    };
    if (incoming.method !== "GET" && incoming.method !== "HEAD") {
      init.body = Readable.toWeb(incoming);
      init.duplex = "half";
    }
    const response = rewrittenR2Request
      ? await runtime.dispatchFetch(rewrittenR2Request.url.href, init)
      : await (url.pathname.startsWith("/operator/") ? api : frontend).fetch(
          new Request(url, init),
        );
    const responseHeaders = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) responseHeaders["set-cookie"] = cookies;
    if (response.ok && incoming.method === "GET" && isR2S3Request) {
      for (const [parameter, name] of [
        ["response-content-type", "content-type"],
        ["response-content-disposition", "content-disposition"],
      ]) {
        const value = url.searchParams.get(parameter);
        if (value !== null) responseHeaders[name] = value;
      }
    }
    outgoing.writeHead(response.status, responseHeaders);
    if (response.body)
      Readable.fromWeb(response.body)
        .on("error", () => outgoing.destroy())
        .pipe(outgoing);
    else outgoing.end();
  } catch {
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(502).end("Application unavailable");
  }
}

function listener() {
  return createServer((incoming, outgoing) => {
    void proxyRequest(incoming, outgoing);
  });
}
const appServer = listener();
const listening = Promise.withResolvers();
appServer.once("error", listening.reject);
appServer.listen(8080, "0.0.0.0", listening.resolve);
await listening.promise;
const dispatching = dispatch();
async function watchDispatch() {
  try {
    await dispatching;
  } catch (error) {
    console.error(error);
    void shutdown(1);
  }
}
void watchDispatch();
console.log(JSON.stringify({ event: "selfhost_ready", runtime: "workerd" }));

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  appServer.close();
  control.close();
  await dispatching.catch(() => {});
  await runtime.dispose();
  jobs.close();
  mail?.close();
  process.exitCode = code;
}
process.once("SIGTERM", () => {
  void shutdown();
});
process.once("SIGINT", () => {
  void shutdown();
});
