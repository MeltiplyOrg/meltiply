import { readFileSync } from "node:fs";
import { parseJsonc } from "./jsonc.mjs";

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

export function wranglerCompatibilityDate(configPath: string | URL): string {
  const override = process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE;
  if (override !== undefined) {
    if (!isoDatePattern.test(override)) {
      throw new TypeError("MELTIPLY_WORKER_COMPATIBILITY_DATE must be an ISO calendar date");
    }
    return override;
  }
  const config = parseJsonc(readFileSync(configPath, "utf8"), String(configPath));
  if (
    typeof config !== "object" ||
    config === null ||
    !("compatibility_date" in config) ||
    typeof config.compatibility_date !== "string" ||
    !isoDatePattern.test(config.compatibility_date)
  ) {
    throw new TypeError(`${String(configPath)} does not declare a compatibility date`);
  }
  return config.compatibility_date;
}
