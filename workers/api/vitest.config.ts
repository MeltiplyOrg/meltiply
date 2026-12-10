import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "src/index.ts",
      miniflare: {
        name: "meltiply-api-test",
        compatibilityDate: "2026-11-29",
        compatibilityFlags: ["nodejs_compat"],
        bindings: {
          ENVIRONMENT: "local",
          APP_URL: "http://localhost:3000",
          MAIL_FROM_ADDRESS: "no-reply@meltiply.test",
          MAIL_FROM_NAME: "Meltiply Test",
          VERSION: "1.0.0-target.0",
        },
        sendEmail: {
          MAIL: { allowedSenderAddresses: ["no-reply@meltiply.test"] },
        },
      },
    }),
  ],
  test: {
    clearMocks: false,
    setupFiles: ["../../scripts/lib/vitest-offline-collector.ts"],
    reporters: process.env.CI
      ? ["default", ["junit", { outputFile: "test-results/junit.xml" }]]
      : ["default"],
    exclude: ["test/**/*.integration.test.ts", "test/**/*.node.test.ts"],
    include: ["test/**/*.test.ts"],
  },
});
