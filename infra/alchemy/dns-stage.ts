import { createHash } from "node:crypto";

import type { ParsedStage } from "./stages";

export const cloudflareDnsNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function dnsStageSuffix(stage: ParsedStage): string {
  if (stage.kind !== "development") return stage.stage;
  const hash = createHash("sha256").update(stage.stage).digest("hex").slice(0, 8);
  const ownerSlug =
    stage.owner
      .replaceAll("_", "-")
      .replace(/-+/g, "-")
      .slice(0, 20)
      .replace(/^-+|-+$/g, "") || "dev";
  return `dev-${ownerSlug}-${hash}`;
}
