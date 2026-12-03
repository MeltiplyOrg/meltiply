import { resolve } from "node:path";
import { Miniflare } from "miniflare";

export async function startRuntime({
  dist,
  metadata,
  dataDirectory,
  appHostname,
  proxySecret,
  workerBindings,
  bundledR2,
  databaseUrls,
  mailConfigured,
  queuePolicies,
  host,
}) {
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
  const runtime = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    cf: {},
    logRequests: false,
    telemetry: { enabled: false },
    defaultPersistRoot: resolve(dataDirectory, "resources"),
    unsafeLocalExplorer: false,
    unsafeProxySharedSecret: proxySecret,
    workers: [
      {
        ...worker("frontend"),
        // Miniflare's loopback entry validates Host and Origin against fetch triggers.
        routes: [`${appHostname}/__selfhost_origin_allow__/*`],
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
          DB_SYSTEM: databaseUrls.system,
          DB_AUTHENTICATED: databaseUrls.authenticated,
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
        hyperdrives: { DB_SYSTEM: databaseUrls.system },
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
  });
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
