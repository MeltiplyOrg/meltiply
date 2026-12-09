import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";

import { verifyDatabaseRoles } from "./infra/alchemy/hyperdrive";
import { meltiplyStackConfigFromEnv } from "./infra/alchemy/release-config";
import { meltiplyProviders, meltiplyResources } from "./infra/alchemy/stack";

export default Alchemy.Stack(
  "meltiply",
  {
    providers: meltiplyProviders,
    state: Cloudflare.state(),
  },
  meltiplyResources(meltiplyStackConfigFromEnv(), verifyDatabaseRoles),
);
