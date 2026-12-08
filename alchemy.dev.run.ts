import { localStackConfig } from "./infra/alchemy/local-stack";
import { meltiplyLocalStack } from "./infra/alchemy/stack";

export default meltiplyLocalStack(localStackConfig(process.env));
