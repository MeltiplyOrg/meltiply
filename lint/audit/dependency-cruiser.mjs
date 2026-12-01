export default {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    {
      name: "no-unresolvable",
      severity: "error",
      from: {},
      to: {
        couldNotResolve: true,
        pathNot: "^(k6(/|$)|cloudflare:|astro:|virtual:)|[?](url|raw)$",
      },
    },
    {
      name: "packages-not-to-apps",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^(workers|frontend)/" },
    },
    {
      name: "frontend-not-to-workers",
      severity: "error",
      from: { path: "^frontend/" },
      to: { path: "^workers/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|coverage|\\.astro|\\.wrangler|generated)/" },
    parser: "swc",
    webpackConfig: { fileName: "lint/audit/resolve-app.mjs" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
