import * as Cloudflare from "@alchemy.run/cloudflare";

import { isLoopbackUrl } from "../../frontend/shared/loopback-url";
import { dnsStageSuffix } from "./dns-stage";
import { defaultManagedWorkerRuntimeConfig } from "./managed-worker";
import type { ParsedStage } from "./stages";
import { meltiplyWorkerCompatibility, meltiplyWorkerObservability } from "./worker-defaults";

export type FrontendAppConfig = {
  readonly version: string;
  readonly appUrl?: string;
  readonly localDevMode?: "worker" | "external";
};

export type PublicSiteConfig = {
  readonly appUrl?: string;
  readonly publicSiteUrl?: string;
  readonly localDevMode?: "worker" | "external";
};

export type FrontendsConfig = FrontendAppConfig & PublicSiteConfig;

export const defaultFrontendsConfig = {
  version: defaultManagedWorkerRuntimeConfig.version,
} satisfies FrontendsConfig;

const compatibility = { date: meltiplyWorkerCompatibility.date };

const localDev = (mode: "worker" | "external" | undefined) =>
  mode === "external" ? { dev: { mode: "external" as const } } : {};

// Framework build processes inherit the deploy environment, so an unset URL is
// declared as "" to keep an ambient value out of the build.
const buildUrl = (url: string | undefined) => url?.trim() ?? "";

const publicUrl = (url: string | undefined, dev: boolean) => {
  const declared = buildUrl(url);
  return !dev && declared && isLoopbackUrl(new URL(declared)) ? "" : declared;
};

const isEphemeral = (stage: ParsedStage) =>
  stage.kind === "development" || stage.kind === "pull-request";

const workersDev = (enabled: boolean) => ({ enabled, previewsEnabled: false });

export function frontendAppProps<const Api>(
  stage: ParsedStage,
  apiWorker: Api,
  config: FrontendAppConfig,
) {
  return {
    name: `meltiply-frontend-${dnsStageSuffix(stage)}`,
    rootDir: "frontend/app",
    main: "src/worker.ts",
    mode: stage.kind === "production" || stage.kind === "staging" ? stage.kind : undefined,
    compatibility,
    observability: meltiplyWorkerObservability,
    workersDev: workersDev(stage.kind !== "production"),
    ...localDev(config.localDevMode),
    assets: {
      notFoundHandling: "single-page-application" as const,
      runWorkerFirst: ["/api", "/api/*", "/health", "/__frontend-telemetry"],
    },
    env: {
      API: apiWorker,
      ENVIRONMENT: stage.stage,
      VERSION: config.version,
      VITE_APP_URL: buildUrl(config.appUrl),
    },
  };
}

export function publicSiteProps(stage: ParsedStage, config: PublicSiteConfig, dev = false) {
  return {
    name:
      stage.kind === "production" ? "meltiply-public" : `meltiply-public-${dnsStageSuffix(stage)}`,
    rootDir: "frontend/public",
    compatibility,
    workersDev: workersDev(isEphemeral(stage)),
    ...localDev(config.localDevMode),
    sessionKVBindingName: false as const,
    prerenderEnvironment: "node" as const,
    astro: { output: "static" as const },
    env: {
      APP_URL: publicUrl(config.appUrl, dev),
      PUBLIC_SITE_URL: publicUrl(config.publicSiteUrl, dev),
    },
    assets: { notFoundHandling: "404-page" as const },
  };
}

export function frontendAppResource(
  stage: ParsedStage,
  apiWorker: Cloudflare.Worker,
  config: FrontendAppConfig,
  options: { readonly domain?: string } = {},
) {
  return Cloudflare.Website.Vite("FrontendApp", {
    ...frontendAppProps(stage, apiWorker, config),
    ...(options.domain === undefined ? {} : { domain: options.domain }),
  });
}

export function publicSiteResource(stage: ParsedStage, config: PublicSiteConfig, dev = false) {
  return Cloudflare.Website.Astro("PublicSite", publicSiteProps(stage, config, dev));
}
