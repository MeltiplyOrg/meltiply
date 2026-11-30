import landmines from "@interfere/landmines";
import { recommended as effectTsgo } from "@effect/tsgo/oxlint-presets";
// @ts-expect-error the package ships no type declarations
import shekohex from "@shekohex/oxc-effect";
// @ts-expect-error the package ships no type declarations
import timmoEffect from "@timmo001/oxlint-rules/effect";
// @ts-expect-error the package ships no type declarations
import timmo from "@timmo001/oxlint-rules/generic";
import cevr from "oxlint-plugin-effect/presets/recommended.json" with { type: "json" };

import antiSlopEffect from "./lint/anti-slop/effect/index.ts";
import antiSlop from "./lint/anti-slop/index.ts";
import { ignorePatterns } from "./lint/audit/ignore-patterns.ts";

const allRules = (prefix: string, plugin: { rules: object }) =>
  Object.fromEntries(Object.keys(plugin.rules).map((name) => [`${prefix}/${name}`, "error"]));

export default {
  categories: { correctness: "off" },
  plugins: ["effecttsgo"],
  options: { typeAware: true },
  ignorePatterns,
  jsPlugins: [
    { name: "landmines", specifier: "@interfere/landmines" },
    { name: "anti-slop", specifier: "./lint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./lint/anti-slop/effect/index.ts" },
    { name: "cevr", specifier: "oxlint-plugin-effect/plugin" },
    { name: "oxc-effect", specifier: "@shekohex/oxc-effect" },
    { name: "timmo", specifier: "@timmo001/oxlint-rules/generic" },
    { name: "timmo-effect", specifier: "@timmo001/oxlint-rules/effect" },
    { name: "element-boundaries", specifier: "eslint-plugin-boundaries" },
  ],
  settings: {
    "boundaries/elements": [
      { type: "package", pattern: "packages/*" },
      { type: "worker", pattern: "workers/*" },
      { type: "frontend", pattern: "frontend/*" },
    ],
  },
  rules: {
    ...effectTsgo.rules,
    ...allRules("landmines", landmines),
    ...allRules("anti-slop", antiSlop),
    ...allRules("anti-slop-effect", antiSlopEffect),
    ...Object.fromEntries(
      Object.entries(cevr.rules)
        .filter(([name]) => name.startsWith("effect/"))
        .map(([name, severity]) => [name.replace("effect/", "cevr/"), severity]),
    ),
    ...allRules("oxc-effect", shekohex),
    ...allRules("timmo", timmo),
    ...allRules("timmo-effect", timmoEffect),
    "element-boundaries/dependencies": [
      "error",
      {
        default: "allow",
        policies: [
          {
            from: { element: { type: "package" } },
            disallow: { to: { element: { type: ["worker", "frontend"] } } },
          },
          {
            from: { element: { type: "frontend" } },
            disallow: { to: { element: { type: "worker" } } },
          },
        ],
      },
    ],
  },
};
