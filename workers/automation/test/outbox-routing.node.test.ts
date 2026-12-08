import { PLATFORM_IDS } from "@meltiply/domain";
import { describe, expect, it } from "vite-plus/test";

import { publishingQueueFor } from "../src/publish-queues";

describe("publishingQueueFor", () => {
  it.each(PLATFORM_IDS)("routes %s to its dedicated publish workload", (platform) => {
    expect(publishingQueueFor(platform)).toBe(`publish-${platform}`);
  });
});
