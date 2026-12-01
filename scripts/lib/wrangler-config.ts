import { readFileSync } from "node:fs";

export function wranglerCompatibilityDate(configPath: string | URL): string {
  const override = process.env.MELTIPLY_WORKER_COMPATIBILITY_DATE;
  if (override !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(override)) {
      throw new TypeError("MELTIPLY_WORKER_COMPATIBILITY_DATE must be an ISO calendar date");
    }
    return override;
  }
  const source = readFileSync(configPath, "utf8");
  const match = /^\s*"compatibility_date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/m.exec(source);
  if (!match?.[1])
    throw new TypeError(`${String(configPath)} does not declare a compatibility date`);
  return match[1];
}
