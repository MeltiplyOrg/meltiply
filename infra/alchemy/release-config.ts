import { defaultMeltiplyStackConfig, type MeltiplyStackConfig } from "./stack";

const booleanEnv = (value: string | undefined, name: string) => {
  if (value === undefined || value === "") return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new TypeError(`${name} must be true or false`);
};

export function meltiplyStackConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MeltiplyStackConfig {
  const rolloutValue = env.MELTIPLY_API_ROLLOUT_PERCENTAGE;
  const rolloutTraffic =
    rolloutValue === undefined || rolloutValue === "" ? undefined : Number(rolloutValue);
  if (
    rolloutTraffic !== undefined &&
    (!Number.isInteger(rolloutTraffic) || rolloutTraffic < 0 || rolloutTraffic > 100)
  ) {
    throw new TypeError("MELTIPLY_API_ROLLOUT_PERCENTAGE must be an integer from 0 through 100");
  }
  const deliveryPaused = booleanEnv(
    env.MELTIPLY_QUEUE_DELIVERY_PAUSED,
    "MELTIPLY_QUEUE_DELIVERY_PAUSED",
  );
  const attachConsumers = booleanEnv(
    env.MELTIPLY_ATTACH_QUEUE_CONSUMERS,
    "MELTIPLY_ATTACH_QUEUE_CONSUMERS",
  );
  const attachCustomDomains = booleanEnv(
    env.MELTIPLY_ATTACH_CUSTOM_DOMAINS,
    "MELTIPLY_ATTACH_CUSTOM_DOMAINS",
  );
  return {
    ...defaultMeltiplyStackConfig,
    queues: {
      ...defaultMeltiplyStackConfig.queues,
      ...(deliveryPaused === undefined ? {} : { deliveryPaused }),
      ...(attachConsumers === undefined ? {} : { attachConsumers }),
    },
    api: {
      ...defaultMeltiplyStackConfig.api,
      ...(rolloutTraffic === undefined ? {} : { rolloutTraffic }),
    },
    edge: {
      ...defaultMeltiplyStackConfig.edge,
      ...(attachCustomDomains === undefined ? {} : { attachCustomDomains }),
      ...(env.CLOUDFLARE_ZONE_ID ? { zoneId: env.CLOUDFLARE_ZONE_ID } : {}),
    },
  };
}
