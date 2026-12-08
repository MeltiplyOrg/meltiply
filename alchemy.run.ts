import * as Cloudflare from "@alchemy.run/cloudflare";

import { meltiplyStackConfigFromEnv } from "./infra/alchemy/release-config";
import { makeMeltiplyStack } from "./infra/alchemy/stack";

export default makeMeltiplyStack(Cloudflare.state(), meltiplyStackConfigFromEnv());
