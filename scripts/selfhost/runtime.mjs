import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const oauthState = { className: "OAuthStateCoordinator", useSQLite: true };
const replyWorkflow = { name: "meltiply-reply-selfhost", className: "ReplyWorkflow" };
const assetWorkflow = { name: "meltiply-asset-selfhost", className: "AssetWorkflow" };

export function alchemyModuleFiles(dist, name, built) {
  const directory = resolve(dist, name);
  const emitted = new Set(built.files.map((file) => file.path));
  if (!emitted.has(built.entry)) throw new Error(`Missing ${name} Alchemy entry ${built.entry}`);
  const chunks = built.files
    .map((file) => file.path)
    .filter((path) => path !== built.entry && path.endsWith(".js"))
    .sort();
  return [built.entry, ...chunks].map((path) => ({
    type: "ESModule",
    path: resolve(directory, path),
  }));
}

function worker({ dist, metadata, workerBindings }, name) {
  const built = metadata[name];
  return {
    name,
    modulesRoot: resolve(dist, name),
    modules: alchemyModuleFiles(dist, name, built),
    compatibilityDate: built.compatibilityDate,
    compatibilityFlags: built.compatibilityFlags,
    bindings: workerBindings(name),
    observability: {
      enabled: true,
      traces: { enabled: true, headSamplingRate: 1, persist: true },
    },
  };
}

const objectStorage = ({ bundledR2 }) => (bundledR2 ? { r2Buckets: bundledR2 } : {});

function frontendWorker(options) {
  return {
    ...worker(options, "frontend"),
    // Miniflare's loopback entry validates Host and Origin against fetch triggers.
    routes: [`${options.appHostname}/__selfhost_origin_allow__/*`],
    serviceBindings: { API: "api" },
    assets: {
      directory: resolve(options.dist, "app"),
      binding: "ASSETS",
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      assetConfig: { not_found_handling: "single-page-application" },
    },
  };
}

function apiWorker(options) {
  return {
    ...worker(options, "api"),
    ...objectStorage(options),
    hyperdrives: {
      DB_SYSTEM: options.databaseUrls.system,
      DB_AUTHENTICATED: options.databaseUrls.authenticated,
    },
    durableObjects: { OAUTH_STATE: { ...oauthState, scriptName: "state" } },
    serviceBindings: {
      AUTOMATION: "automation",
      ...(options.mailConfigured ? { MAIL: { name: "bindings", entrypoint: "MailSender" } } : {}),
    },
  };
}

function automationWorker(options) {
  return {
    ...worker(options, "automation"),
    ...objectStorage(options),
    hyperdrives: { DB_SYSTEM: options.databaseUrls.system },
    durableObjects: {
      MEDIA_PROCESSOR: { className: "MediaProcessorContainer", useSQLite: true },
    },
    workflows: { REPLY_WORKFLOW: replyWorkflow, ASSET_WORKFLOW: assetWorkflow },
    serviceBindings: Object.fromEntries(
      Object.entries(options.queuePolicies).map(([queue, policy]) => [
        policy.binding,
        { name: "bindings", entrypoint: "QueueProducer", props: { queue } },
      ]),
    ),
  };
}

function diagnosticsWorker(options) {
  return {
    ...worker(options, "diagnostics"),
    ...objectStorage(options),
    durableObjects: { OAUTH_STATE: { ...oauthState, scriptName: "state" } },
    workflows: {
      REPLY_WORKFLOW: { ...replyWorkflow, scriptName: "automation" },
      ASSET_WORKFLOW: { ...assetWorkflow, scriptName: "automation" },
    },
  };
}

export async function startRuntime(options) {
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: {},
      logRequests: false,
      telemetry: { enabled: false },
      resourcePersistencePath: resolve(options.dataDirectory, "resources"),
      unsafeLocalExplorer: false,
      unsafeObservability: true,
      unsafeProxySharedSecret: options.proxySecret,
      workers: [
        frontendWorker(options),
        apiWorker(options),
        automationWorker(options),
        { ...worker(options, "state"), durableObjects: { OAUTH_STATE: oauthState } },
        { ...worker(options, "bindings"), bindings: {}, serviceBindings: { HOST: options.host } },
        diagnosticsWorker(options),
      ],
    }),
  );
  await runtime.ready;
  return {
    api: await runtime.getWorker("api"),
    app: await runtime.getWorker("frontend"),
    automation: await runtime.getWorker("automation"),
    diagnostics: await runtime.getWorker("diagnostics"),
    storage: { fetch: (url, init) => runtime.dispatchFetch(url, init) },
    dispose: () => runtime.dispose(),
  };
}
