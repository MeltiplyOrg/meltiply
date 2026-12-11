import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin, lazyPlugins } from "vite-plus";
import { isLoopbackUrl } from "../shared/loopback-url";
import { renderThemeBootstrap, themeBootstrapMarker } from "../shared/theme-bootstrap-source";
import { previewContractPlugin } from "./preview-contract";

const environmentAssignmentPattern = /^([^#=]+)=(.*)$/;
const sourceExtensionPattern = /\.(tsx?|jsx?)$/;

// @cloudflare/vite-plugin only loads CLOUDFLARE_-prefixed vars from the app directory.
const rootEnvFile = fileURLToPath(new URL("../../.env", import.meta.url));
const sharedUiManifest = fileURLToPath(new URL("../shared/package.json", import.meta.url));
const themeBootstrapRuntimeFile = fileURLToPath(
  new URL("../shared/theme-bootstrap.js", import.meta.url),
);
const srcRoot = fileURLToPath(new URL("./src", import.meta.url)).replaceAll("\\", "/");
function parseEnvFile(filePath: string) {
  if (!existsSync(filePath)) return {};
  const content = readFileSync(filePath, "utf-8");
  const parsed: Record<string, string> = {};
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = line.match(environmentAssignmentPattern);
    if (match) {
      parsed[match[1].trim()] = match[2].trim();
    }
  }
  return parsed;
}

function rootEnvReloadPlugin(): Plugin {
  return {
    name: "meltiply-root-env-reload",
    configureServer(server) {
      // Workspace export maps are cached by the resolver. Watch the owning
      // manifest as well as root environment values so live edits cannot leave
      // newly exported fonts or controls unresolved until a manual restart.
      server.watcher.add([rootEnvFile, sharedUiManifest]);
      server.watcher.on("change", (changed) => {
        if (changed === rootEnvFile || changed === sharedUiManifest) void server.restart();
      });
    },
  };
}

function canonicalFrontendOriginPlugin(canonical: URL | undefined): Plugin {
  return {
    name: "meltiply-canonical-frontend-origin",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const requestHost = request.headers.host?.toLowerCase();
        const acceptsHtml = request.headers.accept?.includes("text/html");
        if (!canonical || !requestHost || requestHost === canonical.host || !acceptsHtml) {
          next();
          return;
        }

        const candidate = new URL(request.url ?? "/", canonical.origin);
        const location =
          candidate.origin === canonical.origin ? candidate.href : `${canonical.origin}/`;
        response.writeHead(308, { Location: location });
        response.end();
      });
    },
  };
}

const devOnlyStubModules = new Map<string, string>([
  [
    `${srcRoot}/components/devbox/dev-box`,
    "export const DevBox = () => null; export const DevBoxClientBridge = () => null;",
  ],
  [`${srcRoot}/lib/dev-sign-in`, 'export const localDevOwnerSignIn = { email: "", password: "" };'],
  [
    `${srcRoot}/lib/pseudo-locale`,
    'export const pseudoLocaleEvent = "meltiply:pseudo-locale"; export const isPseudoLocalized = () => false; export const setPseudoLocalization = () => undefined; export const pseudoLocalize = (message) => message;',
  ],
]);

function devOnlyStubPlugin(uiPreview: boolean, building: boolean): Plugin {
  return {
    name: "dev-only-stub",
    enforce: "pre",
    resolveId(id) {
      const normalized = id.replaceAll("\\", "/").replace(sourceExtensionPattern, "");
      if (
        !uiPreview &&
        (normalized.endsWith("/preview/browser") || normalized.endsWith("/preview/controls"))
      )
        return `\0${normalized}`;
    },
    load(id: string) {
      const normalized = id.replaceAll("\\", "/").replace(sourceExtensionPattern, "");
      if (!uiPreview && normalized.endsWith("/preview/browser")) {
        return "export const startPreview = async () => {};";
      }
      if (!uiPreview && normalized.endsWith("/preview/controls")) {
        return "export const PreviewControls = () => null;";
      }
      if (!building) return null;
      if (uiPreview && normalized !== `${srcRoot}/lib/dev-sign-in`) return null;
      return devOnlyStubModules.get(normalized) ?? null;
    },
  };
}

function themeBootstrapPlugin(): Plugin {
  return {
    name: "meltiply-theme-bootstrap",
    transformIndexHtml(html) {
      if (!html.includes(themeBootstrapMarker)) return html;
      const runtime = readFileSync(themeBootstrapRuntimeFile, "utf8");
      return html.replace(
        themeBootstrapMarker,
        `<script>${renderThemeBootstrap(runtime)}</script>`,
      );
    },
  };
}

function resolveAppUrl(rootFileEnv: ReturnType<typeof parseEnvFile>, alchemyManaged: boolean) {
  const url = process.env.APP_URL?.trim() || rootFileEnv.APP_URL?.trim() || undefined;
  return alchemyManaged && url && isLoopbackUrl(new URL(url)) ? undefined : url;
}

// Alchemy hands a Vite build only `VITE_`-prefixed env entries, as inline define values.
function alchemyAppUrlPlugin(): Plugin {
  return {
    name: "meltiply-alchemy-app-url",
    config({ define }) {
      const url = String(JSON.parse(String(define?.["import.meta.env.VITE_APP_URL"] ?? '""')));
      if (!url || isLoopbackUrl(new URL(url))) return {};
      return { define: { "import.meta.env.APP_URL": JSON.stringify(url) } };
    },
  };
}

function frontendWorkerConfig(localApp: boolean, localApiPort: number) {
  const selected = process.env.CLOUDFLARE_ENV;
  const environment = selected === "staging" || selected === "production" ? selected : undefined;
  return {
    name: environment === "staging" ? "meltiply-frontend-staging" : "meltiply-frontend",
    main: "src/worker.ts",
    workers_dev: environment === "staging",
    preview_urls: false,
    compatibility_date: "2026-11-29",
    assets: {
      directory: "dist/client",
      binding: "ASSETS",
      not_found_handling: "single-page-application" as const,
      run_worker_first: ["/api", "/api/*", "/health", "/operator/v1/*", "/__frontend-telemetry"],
    },
    ...(environment === undefined
      ? {}
      : { services: [{ binding: "API", service: "meltiply-api" }] }),
    vars: {
      ENVIRONMENT: environment ?? "local",
      VERSION: "1.0.0-target.0",
      // Local fallback origin for /api/* proxying. A production-mode
      // build bakes this config for `vp preview`, which serves locally
      // even though CLOUDFLARE_ENV selected a deployed environment;
      // the loopback app URL is what marks the build as local. Deployed
      // environments have a non-loopback URL, omit the var, and route
      // through the API service binding above. The worker prefers
      // API_ORIGIN over the binding, matching the old Wrangler config.
      ...(environment === undefined || localApp
        ? { API_ORIGIN: `http://127.0.0.1:${localApp ? localApiPort : 8787}` }
        : {}),
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        head_sampling_rate: 1,
        invocation_logs: true,
        persist: true,
      },
      traces: {
        enabled: true,
        head_sampling_rate: 0.1,
        persist: true,
      },
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const uiPreview = mode === "ui-preview";
  const alchemyManaged = process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED === "1";
  const rootFileEnv = uiPreview ? {} : parseEnvFile(rootEnvFile);
  const frontendUrl = uiPreview ? undefined : resolveAppUrl(rootFileEnv, alchemyManaged);
  const canonical = frontendUrl ? new URL(frontendUrl) : undefined;
  const bakedUrl = alchemyManaged ? undefined : frontendUrl;
  const rawLocalApiPort = process.env.MELTIPLY_API_PORT || rootFileEnv.MELTIPLY_API_PORT || "8787";
  const localApiPort = Number(rawLocalApiPort);
  if (!Number.isInteger(localApiPort) || localApiPort < 1 || localApiPort > 65535) {
    throw new Error(`Invalid MELTIPLY_API_PORT: ${rawLocalApiPort}`);
  }
  const localApp = canonical !== undefined && isLoopbackUrl(canonical);
  return {
    define: uiPreview
      ? { "import.meta.env.APP_URL": JSON.stringify("") }
      : bakedUrl
        ? { "import.meta.env.APP_URL": JSON.stringify(bakedUrl) }
        : {},
    build: uiPreview ? { outDir: "dist/ui-preview" } : {},
    plugins: lazyPlugins(() => [
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        codeSplittingOptions: {
          defaultBehavior: [["component"], ["notFoundComponent"]],
        },
        quoteStyle: "double",
        semicolons: true,
      }),
      react(),
      uiPreview && previewContractPlugin(),
      alchemyManaged && alchemyAppUrlPlugin(),
      !uiPreview &&
        !alchemyManaged &&
        cloudflare({
          inspectorPort: 9230,
          viteEnvironment: { name: "frontend" },
          config: () => frontendWorkerConfig(localApp, localApiPort),
        }),
      rootEnvReloadPlugin(),
      canonicalFrontendOriginPlugin(canonical),
      themeBootstrapPlugin(),
      devOnlyStubPlugin(uiPreview, command === "build"),
    ]),
    server: {
      host: process.env.FRONTEND_DEV_HOST ?? "127.0.0.1",
      port: Number(process.env.MELTIPLY_FRONTEND_PORT ?? 3000),
      allowedHosts: canonical ? [canonical.hostname] : [],
    },
    resolve: {
      // DEV-only Agentation is a React peer dependency. Keep its optimized
      // chunks on the same React singleton as the application and React DOM.
      dedupe: ["react", "react-dom"],
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
  };
});
