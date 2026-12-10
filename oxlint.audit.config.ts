import { antipattern, correctness } from "@effect/tsgo/oxlint-presets";

import { ignorePatterns } from "./lint/audit/ignore-patterns.ts";

const error = (prefix: string, names: string[]) =>
  Object.fromEntries(names.map((name) => [`${prefix}/${name}`, "error"]));

export default {
  categories: { correctness: "off" },
  plugins: ["typescript", "effecttsgo"],
  options: { typeAware: true },
  ignorePatterns,
  jsPlugins: [
    { name: "landmines", specifier: "@interfere/landmines" },
    { name: "anti-slop", specifier: "./lint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./lint/anti-slop/effect/index.ts" },
    { name: "cevr", specifier: "oxlint-plugin-effect/plugin" },
  ],
  rules: {
    ...correctness.rules,
    ...antipattern.rules,
    eqeqeq: ["error", "always", { null: "ignore" }],
    "array-callback-return": "error",
    "no-promise-executor-return": "error",
    "preserve-caught-error": "error",
    ...error("typescript", [
      "await-thenable",
      "no-misused-promises",
      "no-non-null-assertion",
      "no-unnecessary-type-assertion",
      "no-unsafe-argument",
      "no-unsafe-assignment",
      "no-unsafe-call",
      "no-unsafe-member-access",
      "no-unsafe-return",
      "no-unsafe-type-assertion",
      "only-throw-error",
      "require-array-sort-compare",
      "switch-exhaustiveness-check",
      "use-unknown-in-catch-callback-variable",
    ]),
    ...error("anti-slop", [
      "no-array-filter-map",
      "no-known-value-widening",
      "no-reduce-accumulator-copy",
      "no-reflect-apply",
      "no-reflect-get",
      "no-unknown-returns",
      "no-unknown-type-aliases",
      "no-widen-then-assert",
    ]),
    ...error("anti-slop-effect", ["no-manual-effect-error-tag", "no-service-constructor-imports"]),
    ...error("cevr", ["noSilentCatchAll", "noUnboundedConcurrency", "noUnboundedRetry"]),
    ...error("landmines", [
      "no-clipboard-read-text",
      "no-conditional-expect",
      "no-elapsed-time-bound",
      "no-fixed-sleep",
      "no-imported-mutation",
      "no-project-max-workers",
      "no-shared-signal",
      "no-silent-catch",
      "no-stale-render-assertion",
      "no-styling-class-assertion",
      "no-unsignaled-poll",
      "strict-msw",
    ]),
  },
  overrides: [
    {
      files: ["workers/state/src/index.ts"],
      rules: {
        "effecttsgo/return-effect-in-gen": "off",
        "effecttsgo/strict-effect-provide": "off",
        "effecttsgo/unstable-api-usage": "off",
      },
    },
    {
      files: ["infra/alchemy/state-worker.ts"],
      rules: { "effecttsgo/strict-effect-provide": "off" },
    },
    {
      files: [
        "infra/alchemy/api-worker.ts",
        "infra/alchemy/automation-queue-runtime.test.ts",
        "infra/alchemy/automation-worker.ts",
        "infra/alchemy/test-fixtures/automation-queue-probe-worker.ts",
        "infra/alchemy/test-fixtures/automation-queue-producer-worker.ts",
        "workers/api/src/alchemy-worker.ts",
        "workers/automation/src/alchemy.ts",
        "workers/automation/src/alchemy-worker.ts",
        "workers/automation/test-support/alchemy.ts",
      ],
      rules: { "effecttsgo/strict-effect-provide": "off" },
    },
    {
      files: [
        "infra/alchemy/test-fixtures/automation-queue-producer-worker.ts",
        "workers/api/src/alchemy-worker.ts",
        "workers/automation/src/alchemy-worker.ts",
        "workers/automation/test-support/alchemy.ts",
      ],
      rules: { "effecttsgo/unstable-api-usage": "off" },
    },
    {
      files: ["workers/state/src/oauth-state-methods.ts"],
      rules: { "effecttsgo/lazy-effect": "off" },
    },
    {
      files: [
        "infra/alchemy/automation-event-source.ts",
        "workers/automation/src/queue-event-source.ts",
      ],
      rules: {
        "effecttsgo/unsafe-effect-type-assertion": "off",
        "typescript/no-unsafe-type-assertion": "off",
      },
    },
    {
      files: ["workers/automation/src/queue-event-source.ts"],
      rules: { "effecttsgo/any-unknown-in-error-context": "off" },
    },
    {
      files: ["**/*.{js,mjs,cjs}"],
      rules: {
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-return": "off",
      },
    },
    {
      files: ["scripts/selfhost/build.mjs", "scripts/build-worker.mjs"],
      rules: {
        "effecttsgo/any-unknown-in-error-context": "off",
        "effecttsgo/unstable-api-usage": "off",
      },
    },
    {
      files: ["scripts/selfhost/alchemy-spike/**"],
      rules: {
        "effecttsgo/any-unknown-in-error-context": "off",
        "effecttsgo/unstable-api-usage": "off",
      },
    },
    {
      files: ["frontend/app/src/lib/redirects.ts"],
      rules: {
        "typescript/only-throw-error": "off",
      },
    },
    {
      files: ["**/*.{test,spec}.{ts,tsx,mts,cts,mjs,js}", "**/{test,test-support,e2e}/**"],
      rules: {
        "typescript/no-non-null-assertion": "off",
        "typescript/no-unsafe-argument": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-type-assertion": "off",
        "typescript/only-throw-error": "off",
      },
    },
  ],
};
