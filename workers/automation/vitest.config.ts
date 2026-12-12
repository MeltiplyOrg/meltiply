import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "test-support/worker-entry.ts",
      miniflare: {
        name: "meltiply-automation-test",
        compatibilityDate: "2026-11-29",
        compatibilityFlags: ["nodejs_compat"],
        bindings: {
          ENVIRONMENT: "test",
          VERSION: "1.0.0-target.0",
        },
      },
    }),
  ],
  test: {
    clearMocks: false,
    reporters: process.env.CI
      ? ["default", ["junit", { outputFile: "test-results/junit.xml" }]]
      : ["default"],
    exclude: ["test/**/*.integration.test.ts", "test/**/*.node.test.ts"],
    include: ["test/**/*.test.ts"],
  },
});
