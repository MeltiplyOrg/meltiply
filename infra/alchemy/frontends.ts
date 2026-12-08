import * as Cloudflare from "@alchemy.run/cloudflare";
import { createHash } from "node:crypto";

import type { ParsedStage } from "./stages";

export type FrontendAppConfig = {
  readonly version: string;
  readonly appUrl?: string;
};

export type PublicSiteConfig = {
  readonly appUrl?: string;
  readonly publicSiteUrl?: string;
};

const compatibility = { date: "2026-11-29" };

const observability = {
  enabled: true,
  logs: { enabled: true, headSamplingRate: 1, invocationLogs: true, persist: true },
  traces: { enabled: true, headSamplingRate: 0.1, persist: true },
};

const trailingHyphensPattern = /-+$/;
const workerStageSuffix = (stage: ParsedStage) => {
  if (stage.kind !== "development") return stage.stage;
  const owner = stage.owner.replaceAll("_", "-").slice(0, 28).replace(trailingHyphensPattern, "");
  const digest = createHash("sha256").update(stage.stage).digest("hex").slice(0, 8);
  return `dev-${owner}-${digest}`;
};
// Framework build processes inherit the deploy environment, so an unset URL is
// declared as "" to keep an ambient value out of the build.
const buildUrl = (url: string | undefined) => url?.trim() ?? "";

const isEphemeral = (stage: ParsedStage) =>
  stage.kind === "development" || stage.kind === "pull-request";

const workersDev = (enabled: boolean) => ({ enabled, previewsEnabled: false });

export function frontendAppProps<const Api>(
  stage: ParsedStage,
  apiWorker: Api,
  config: FrontendAppConfig,
) {
  return {
    name: `meltiply-frontend-${workerStageSuffix(stage)}`,
    rootDir: "frontend/app",
    main: "src/worker.ts",
    mode: stage.kind === "production" || stage.kind === "staging" ? stage.kind : undefined,
    compatibility,
    observability,
    workersDev: workersDev(stage.kind !== "production"),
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

export function publicSiteProps(stage: ParsedStage, config: PublicSiteConfig) {
  return {
    name:
      stage.kind === "production"
        ? "meltiply-public"
        : `meltiply-public-${workerStageSuffix(stage)}`,
    rootDir: "frontend/public",
    compatibility,
    workersDev: workersDev(isEphemeral(stage)),
    sessionKVBindingName: false as const,
    prerenderEnvironment: "node" as const,
    astro: { output: "static" as const },
    env: {
      APP_URL: buildUrl(config.appUrl),
      PUBLIC_SITE_URL: buildUrl(config.publicSiteUrl),
    },
    assets: { notFoundHandling: "404-page" as const },
  };
}

export function frontendAppResource(
  stage: ParsedStage,
  apiWorker: Cloudflare.Worker,
  config: FrontendAppConfig,
) {
  return Cloudflare.Website.Vite("FrontendApp", frontendAppProps(stage, apiWorker, config));
}

export function publicSiteResource(stage: ParsedStage, config: PublicSiteConfig) {
  return Cloudflare.Website.Astro("PublicSite", publicSiteProps(stage, config));
}
