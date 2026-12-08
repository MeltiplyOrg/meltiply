import * as Alchemy from "alchemy";
import type { State } from "alchemy/State";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Layer from "effect/Layer";

import { releaseCredentialsResources, type ReleaseCredentialsConfig } from "./credentials";

export const releaseCredentialsProviders = Layer.mergeAll(
  Cloudflare.providers(),
  GitHub.providers(),
);

export const makeReleaseCredentialsStack = <Requirements extends Alchemy.StackServices>(
  state: Layer.Layer<State, never, Requirements>,
  config: ReleaseCredentialsConfig,
) =>
  Alchemy.Stack(
    "meltiply-release-credentials",
    {
      providers: releaseCredentialsProviders,
      state,
    },
    releaseCredentialsResources(config),
  );
