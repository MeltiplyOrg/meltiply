import { describe, expect, it } from "vite-plus/test";

import { createApiApp } from "../src/app";
import type { ApiWorkerEnv } from "../src/env";

describe("Hono v5 error behavior", () => {
  it("wraps non-Error rejections before they escape the API error boundary", async () => {
    const app = createApiApp();
    app.get("/probe/non-error", () => Promise.reject("plain session infrastructure failure"));
    const env: ApiWorkerEnv = { ENVIRONMENT: "test", VERSION: "test" };

    const response = await app.request("/probe/non-error", {}, env);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "internal_error",
        message: "An unexpected error occurred.",
      },
    });
  });
});
