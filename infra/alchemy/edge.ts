import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";

import type { ParsedStage } from "./stages";

export type OperatorAccessConfig = {
  readonly enabled?: boolean;
  readonly hostname?: string;
  readonly emailDomains?: readonly string[];
  readonly applicationName?: string;
  readonly tags?: readonly string[];
};

export type EdgeConfig = {
  readonly attachCustomDomains?: boolean;
  readonly zoneId?: string;
  readonly manageZoneSecurity?: boolean;
  readonly protectedAppHostnames?: Readonly<Record<string, string>>;
  readonly managedWafRulesetId?: string;
  readonly rateLimitRequestsPerMinute?: number;
  readonly operatorAccess?: OperatorAccessConfig;
};

export const defaultEdgeConfig = {
  attachCustomDomains: false,
  rateLimitRequestsPerMinute: 120,
  operatorAccess: { enabled: false },
} satisfies EdgeConfig;

const hostnamePattern = /^[a-z0-9][a-z0-9.-]*[a-z0-9]$/;
const emailDomainPattern =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function hostnameFromAppUrl(appUrl: string): string {
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    throw new TypeError("edge APP_URL must be an HTTPS origin");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new TypeError(
      "edge APP_URL must be an HTTPS origin without credentials, port, path, query, or fragment",
    );
  }
  if (!hostnamePattern.test(url.hostname)) {
    throw new TypeError("edge APP_URL hostname must be a bare lowercase DNS hostname");
  }
  return url.hostname;
}

export function managesZoneSecurity(stage: ParsedStage, config: EdgeConfig): boolean {
  return config.manageZoneSecurity ?? stage.kind === "staging";
}

export function protectedAppHostnames(
  stage: ParsedStage,
  appHostname: string,
  config: EdgeConfig,
): Readonly<Record<string, string>> {
  const hostnames = config.protectedAppHostnames ?? { [stage.stage]: appHostname };
  for (const [environment, hostname] of Object.entries(hostnames)) {
    if (environment.trim() === "" || !hostnamePattern.test(hostname)) {
      throw new TypeError(
        "protected app hostnames must map environments to bare lowercase DNS hostnames",
      );
    }
  }
  if (hostnames[stage.stage] !== appHostname) {
    throw new TypeError("zone security coverage must include this stage's exact app hostname");
  }
  return hostnames;
}

export function protectedHostExpression(hostnames: Readonly<Record<string, string>>): string {
  const protectedHostnames = [...new Set(Object.values(hostnames))].sort();
  if (protectedHostnames.length === 0) {
    throw new TypeError("zone security requires at least one protected app hostname");
  }
  if (protectedHostnames.length === 1) {
    return `http.host eq ${JSON.stringify(protectedHostnames[0])}`;
  }
  return `http.host in {${protectedHostnames.map((hostname) => JSON.stringify(hostname)).join(" ")}}`;
}

export function rateLimitExpression(hostnames: Readonly<Record<string, string>>): string {
  return `(${protectedHostExpression(hostnames)} and starts_with(http.request.uri.path, "/api/"))`;
}

export function rateLimitRequestsPerMinute(config: EdgeConfig): number {
  const value = config.rateLimitRequestsPerMinute ?? 120;
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError("the per-IP request threshold must be a positive integer");
  }
  return value;
}

export function operatorAccessSettings(config: OperatorAccessConfig | undefined) {
  if (config?.enabled !== true) return undefined;
  const hostname = config.hostname?.trim() ?? "";
  if (!hostnamePattern.test(hostname)) {
    throw new TypeError("operator Access requires a bare lowercase operator hostname");
  }
  const emailDomains = [...new Set(config.emailDomains ?? [])].sort();
  if (
    emailDomains.length === 0 ||
    emailDomains.some(
      (domain) => domain.trim() === "" || domain.includes("*") || !emailDomainPattern.test(domain),
    )
  ) {
    throw new TypeError("operator Access requires explicit, non-wildcard email domains");
  }
  return {
    emailDomains,
    hostname,
  } as const;
}

const titleEnvironment = (stage: string) =>
  stage
    .split(/[-_]/g)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");

export function operatorAccessResources(
  stage: ParsedStage,
  config: OperatorAccessConfig | undefined,
) {
  return Effect.gen(function* () {
    const settings = operatorAccessSettings(config);
    if (settings === undefined) return undefined;
    const applicationName =
      config?.applicationName ?? `Meltiply ${titleEnvironment(stage.stage)} Operations`;
    const policy = yield* Cloudflare.Access.Policy("OperatorAccessPolicy", {
      name: `${applicationName} operators`,
      decision: "allow",
      include: settings.emailDomains.map((domain) => ({ emailDomain: { domain } })),
      sessionDuration: "8h",
    });
    const application = yield* Cloudflare.Access.Application("OperatorAccessApplication", {
      name: applicationName,
      domain: settings.hostname,
      type: "self_hosted",
      sessionDuration: "8h",
      autoRedirectToIdentity: true,
      enableBindingCookie: true,
      httpOnlyCookieAttribute: true,
      optionsPreflightBypass: false,
      sameSiteCookieAttribute: "strict",
      tags: [...(config?.tags ?? [])],
      policies: [{ id: policy.policyId }],
    });
    return { application, policy, ...settings };
  });
}

export function zoneSecurityResources(stage: ParsedStage, config: EdgeConfig, appHostname: string) {
  return Effect.gen(function* () {
    const owner = managesZoneSecurity(stage, config);
    const hostnames = protectedAppHostnames(stage, appHostname, config);
    if (!owner || config.zoneId === undefined) {
      return { hostnames, owner };
    }
    const zone = Cloudflare.Zone.Zone.lookup({ zoneId: config.zoneId });
    const hostExpression = protectedHostExpression(hostnames);
    const rateLimit = yield* Cloudflare.Ruleset.Ruleset("ZoneRateLimitRuleset", {
      zone,
      phase: "http_ratelimit",
      name: "Meltiply API rate controls",
      description: "Bound per-IP limit for the protected API surfaces.",
      rules: [
        {
          action: "block",
          description: "Block sustained API request bursts.",
          enabled: true,
          expression: `(${hostExpression} and starts_with(http.request.uri.path, "/api/"))`,
          ref: "meltiply-api-per-ip",
          ratelimit: {
            characteristics: ["cf.colo.id", "ip.src"],
            mitigationTimeout: 60,
            period: 60,
            requestsPerPeriod: rateLimitRequestsPerMinute(config),
            requestsToOrigin: true,
          },
        },
      ],
    });
    const managedWaf = config.managedWafRulesetId
      ? yield* Cloudflare.Ruleset.Ruleset("ZoneManagedWafRuleset", {
          zone,
          phase: "http_request_firewall_managed",
          name: "Meltiply managed WAF",
          description: "Cloudflare managed protections for the protected apps.",
          rules: [
            {
              action: "execute",
              description: "Execute the approved Cloudflare managed ruleset.",
              enabled: true,
              expression: hostExpression,
              ref: "meltiply-managed-waf",
              actionParameters: { id: config.managedWafRulesetId },
            },
          ],
        })
      : undefined;
    return { hostnames, managedWaf, owner, rateLimit };
  });
}
