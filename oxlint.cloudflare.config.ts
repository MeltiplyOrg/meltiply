import cloudflare from "@cloudflare/oxlint-config";

import { ignorePatterns } from "./lint/audit/ignore-patterns.ts";

export default {
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns,
};
