import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

const cloudflareWorkersShim = fileURLToPath(
  new URL("./test/fixtures/cloudflare-workers-shim.ts", import.meta.url),
);

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": cloudflareWorkersShim,
    },
  },
  test: {
    clearMocks: false,
    environment: "node",
    fsModuleCache: true,
    include: ["test/**/*.node.test.ts"],
    coverage: {
      enabled: true,
      provider: "istanbul",
      thresholds: {
        statements: 50,
        branches: 35,
        functions: 50,
        lines: 50,
      },
    },
    reporters: process.env.CI
      ? ["default", ["junit", { outputFile: "test-results/junit.xml" }]]
      : ["default"],
  },
});
