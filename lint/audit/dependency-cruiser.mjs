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
    {
      name: "workers-not-to-frontend",
      severity: "error",
      from: { path: "^workers/" },
      to: { path: "^frontend/" },
    },
    {
      name: "workers-api-src-isolated",
      severity: "error",
      from: { path: "^workers/api/src/" },
      to: { path: "^workers/(?:automation|state)/" },
    },
    {
      name: "workers-automation-src-isolated",
      severity: "error",
      from: { path: "^workers/automation/src/" },
      to: { path: "^workers/(?:api|state)/" },
    },
    {
      name: "workers-state-src-isolated",
      severity: "error",
      from: { path: "^workers/state/src/" },
      to: { path: "^workers/(?:api|automation)/" },
    },
    {
      name: "shared-ui-not-to-apps",
      severity: "error",
      from: { path: "^frontend/shared/" },
      to: { path: "^frontend/(?:app|public)/" },
    },
    {
      name: "automation-effect-no-pg",
      severity: "error",
      from: { path: "^workers/automation/src/effect/" },
      to: { path: "(?:^|/)pg(?:/|$)" },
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
