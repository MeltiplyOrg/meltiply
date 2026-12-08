import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Effect from "effect/Effect";

const deploymentPermissionGroupIds = [
  "e086da7e2179491d91ee5f35b3ca210a",
  "28f4b596e7d643029c524985477ae49a",
  "bf7481a1826f439697cb59a20b22293e",
  "721b2f51fba74871bd361de65aeb7e03",
  "366f57075ffc42689627bcf8242a1b6d",
  "bdbcd690c763475a985e8641dddc09f7",
  "82c075da3f4647a2a03becd0fe240f8a",
  "adc8fa2bc6124928a8b3314dc63a1235",
  "1e13c5124ca64b72b1969a67e8829049",
] as const;

const zonePermissionGroupIds = [
  "c8fed203ed3043cba015a93ad1616f1f",
  "4755a26eedb94da69e1066d98aa820be",
  "fb6778dc191143babbfaa57993f1d275",
] as const;

const accountResource = (accountId: string) => `com.cloudflare.api.account.${accountId}` as const;
const zoneResource = (zoneId: string) => `com.cloudflare.api.account.zone.${zoneId}` as const;
const cloudflareIdPattern = /^[0-9a-f]{32}$/;
const repositoryNamePattern = /^[A-Za-z0-9_.-]+$/;
const repositoryOwnerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const secretEnvironmentPattern = /^(staging|production)$/;

export type ReleaseCredentialEnvironment = "staging" | "production";

export type ReleaseCredentialsConfig = {
  readonly accountId: string;
  readonly owner: string;
  readonly repository: string;
  readonly zoneId?: string;
  readonly expiresOn?: string;
  readonly environments?: readonly ReleaseCredentialEnvironment[];
};

export function validateReleaseCredentialsConfig(config: ReleaseCredentialsConfig) {
  if (!cloudflareIdPattern.test(config.accountId)) {
    throw new TypeError("credentials stack accountId must be a 32-character lowercase hex id");
  }
  if (config.zoneId !== undefined && !cloudflareIdPattern.test(config.zoneId)) {
    throw new TypeError("credentials stack zoneId must be a 32-character lowercase hex id");
  }
  if (
    !repositoryOwnerPattern.test(config.owner) ||
    !repositoryNamePattern.test(config.repository)
  ) {
    throw new TypeError("credentials stack requires a valid GitHub owner and repository name");
  }
  for (const environment of config.environments ?? ["staging", "production"]) {
    if (!secretEnvironmentPattern.test(environment)) {
      throw new TypeError(
        "credential secrets can target only the staging or production GitHub environments",
      );
    }
  }
  if (config.expiresOn !== undefined && Number.isNaN(Date.parse(config.expiresOn))) {
    throw new TypeError("credential token expiresOn must be an ISO timestamp");
  }
  return config;
}

export function releaseTokenPolicies(accountId: string, zoneId?: string) {
  if (!cloudflareIdPattern.test(accountId)) {
    throw new TypeError("accountId must be a 32-character lowercase hex id");
  }
  const account = accountResource(accountId);
  const policies = [
    {
      effect: "allow" as const,
      permissionGroups: deploymentPermissionGroupIds.map((id) => ({ id })),
      resources: { [account]: "*" },
    },
  ];
  if (zoneId === undefined) return policies;
  return [
    ...policies,
    {
      effect: "allow" as const,
      permissionGroups: zonePermissionGroupIds.map((id) => ({ id })),
      resources: { [account]: { [zoneResource(zoneId)]: "*" } },
    },
  ];
}

const tokenSecretName = (_environment: ReleaseCredentialEnvironment) => "CLOUDFLARE_API_TOKEN";

export function releaseCredentialsResources(config: ReleaseCredentialsConfig) {
  return Effect.gen(function* () {
    validateReleaseCredentialsConfig(config);
    const environments = config.environments ?? ["staging", "production"];
    const tokens = [];
    for (const environment of environments) {
      const token = yield* Cloudflare.ApiToken.AccountApiToken(
        `ReleaseToken${environment === "production" ? "Production" : "Staging"}`,
        {
          name: `meltiply-${environment}-alchemy-deploy`,
          accountId: config.accountId,
          policies: releaseTokenPolicies(config.accountId, config.zoneId),
          ...(config.expiresOn === undefined ? {} : { expiresOn: config.expiresOn }),
        },
      );
      const secret = yield* GitHub.Secret(`ReleaseTokenSecret${environment}`, {
        owner: config.owner,
        repository: config.repository,
        environment,
        name: tokenSecretName(environment),
        value: token.value,
      });
      tokens.push({ environment, secret, secretName: tokenSecretName(environment), token });
    }
    return { tokens };
  });
}
