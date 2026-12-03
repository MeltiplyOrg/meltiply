import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "./jsonc.mjs";

const isoDate = z.iso.date();
const configSchema = z.object({ compatibility_date: isoDate });

export function wranglerCompatibilityDate(configPath: string | URL): string {
  const override = process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE;
  if (override !== undefined) {
    const parsed = isoDate.safeParse(override);
    if (!parsed.success) {
      throw new TypeError("MELTIPLY_WORKER_COMPATIBILITY_DATE must be an ISO calendar date");
    }
    return parsed.data;
  }
  const config = configSchema.safeParse(
    parseJsonc(readFileSync(configPath, "utf8"), String(configPath)),
  );
  if (!config.success) {
    throw new TypeError(`${String(configPath)} does not declare a compatibility date`);
  }
  return config.data.compatibility_date;
}
