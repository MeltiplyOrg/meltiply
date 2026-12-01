import { ignorePatterns } from "./lint/audit/ignore-patterns.ts";

export default {
  categories: { correctness: "off" },
  plugins: [],
  ignorePatterns,
  jsPlugins: [
    { name: "landmines", specifier: "@interfere/landmines" },
    { name: "anti-slop", specifier: "./lint/anti-slop/index.ts" },
  ],
  rules: {
    complexity: ["error", { max: 20 }],
    "max-depth": ["error", { max: 5 }],
    "max-lines": ["error", { max: 400, skipBlankLines: true }],
    "max-lines-per-function": ["error", { max: 80, skipBlankLines: true }],
    "max-params": ["error", { max: 6 }],
    "landmines/no-flake-masking": "error",
    "landmines/no-test-doubles": "error",
    "anti-slop/no-runtime-typeof": ["error", { allowInTypeGuards: true }],
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
  },
  overrides: [
    {
      files: ["**/*.{test,spec}.{ts,tsx,mts,cts,mjs,js}", "**/{test,test-support,e2e}/**"],
      rules: { "max-lines": "off", "max-lines-per-function": "off" },
    },
    {
      files: ["frontend/app/src/test/ui-sdk-setup.ts"],
      rules: { "landmines/no-test-doubles": "off" },
    },
  ],
};
