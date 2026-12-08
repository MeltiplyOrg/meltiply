// GitHub environment protection is external state: configure required reviewers
// manually for staging, production, and pull-request before using the release
// workflows. The pull-request environment is not provisioned here because its
// credentials must stay isolated and ephemeral.
import * as Cloudflare from "@alchemy.run/cloudflare";

import { makeReleaseCredentialsStack } from "./infra/alchemy/credentials-stack";
import type { ReleaseCredentialsConfig } from "./infra/alchemy/credentials";

const required = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new TypeError(`${name} is required for the release credentials stack`);
  return value;
};

const config = {
  accountId: required("CLOUDFLARE_ACCOUNT_ID"),
  owner: required("GITHUB_REPOSITORY_OWNER"),
  repository: required("GITHUB_REPOSITORY_NAME"),
  ...(process.env.CLOUDFLARE_ZONE_ID ? { zoneId: process.env.CLOUDFLARE_ZONE_ID } : {}),
  ...(process.env.MELTIPLY_RELEASE_TOKEN_EXPIRES_ON
    ? { expiresOn: process.env.MELTIPLY_RELEASE_TOKEN_EXPIRES_ON }
    : {}),
} satisfies ReleaseCredentialsConfig;

export default makeReleaseCredentialsStack(Cloudflare.state(), config);
