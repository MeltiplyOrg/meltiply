import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const excludedDirs = new Set(["node_modules", "dist", "generated", ".astro", ".wrangler"]);

function collectSourceFiles(root, files = []) {
  for (const entry of readdirSync(root)) {
    if (excludedDirs.has(entry)) continue;
    const path = join(root, entry);
    if (statSync(path).isDirectory()) {
      collectSourceFiles(path, files);
    } else if (
      /\.[cm]?tsx?$/.test(entry) &&
      !entry.includes(".test.") &&
      !entry.includes(".spec.")
    ) {
      files.push(path);
    }
  }
  return files;
}

function collectTypeScriptFiles(root, files = []) {
  for (const entry of readdirSync(root)) {
    if (excludedDirs.has(entry)) continue;
    const path = join(root, entry);
    if (statSync(path).isDirectory()) collectTypeScriptFiles(path, files);
    else if (/\.[cm]?tsx?$/.test(entry)) files.push(path);
  }
  return files;
}

function collectIdentifiers(pattern) {
  const occurrences = new Map();
  for (const workspace of ["packages", "workers", "frontend"]) {
    for (const file of collectSourceFiles(join(repositoryRoot, workspace))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(pattern)) {
        const id = match[1];
        const sites = occurrences.get(id) ?? [];
        sites.push(relative(repositoryRoot, file));
        occurrences.set(id, sites);
      }
    }
  }
  return [...occurrences.entries()].filter(([, sites]) => sites.length > 1);
}

test("Data.TaggedError tags are unique across packages, workers, and frontend", () => {
  const duplicates = collectIdentifiers(/Data\.TaggedError\(\s*["']([^"']+)["']\s*\)/g);
  assert.deepEqual(
    duplicates,
    [],
    `Duplicate Data.TaggedError tags found: ${JSON.stringify(duplicates)}`,
  );
});

test("Context.Service identifiers are unique across packages, workers, and frontend", () => {
  const duplicates = collectIdentifiers(
    /Context\.Service<[\s\S]*?>\(\)\(\s*["']([^"']+)["']\s*\)/g,
  );
  assert.deepEqual(
    duplicates,
    [],
    `Duplicate Context.Service identifiers found: ${JSON.stringify(duplicates)}`,
  );
});

test("frontend MSW usage stays on the version 3 API", () => {
  const root = join(repositoryRoot, "frontend/app/src");
  const offenders = [];
  for (const file of collectTypeScriptFiles(root)) {
    const source = readFileSync(file, "utf8");
    if (
      /(?:from\s+|import\s*\(\s*)["']msw["']/.test(source) ||
      source.includes("onUnhandledRequest")
    )
      offenders.push(relative(repositoryRoot, file));
  }
  assert.deepEqual(
    offenders,
    [],
    `Use msw/http protocol entrypoints and onUnhandledFrame with MSW 3: ${offenders.join(", ")}`,
  );
});

test("frontend globals.css declares @layer ui-sdk before Tailwind import", () => {
  const css = readFileSync(join(repositoryRoot, "frontend/app/src/app/globals.css"), "utf8");
  const uiSdkLayerIndex = css.indexOf("@layer ui-sdk;");
  const tailwindImportIndex = css.indexOf('@import "tailwindcss";');
  assert.ok(uiSdkLayerIndex >= 0, "globals.css must declare `@layer ui-sdk;`");
  assert.ok(tailwindImportIndex >= 0, 'globals.css must import `"tailwindcss"`');
  assert.ok(
    uiSdkLayerIndex < tailwindImportIndex,
    '`@layer ui-sdk;` must precede `@import "tailwindcss";` so shared utilities win over UI SDK defaults',
  );
});

test("UI preview worker remains isolated with no backend bindings or secrets", async () => {
  const { previewWorkerOptions } = await import("../frontend/app/e2e/preview-server.mjs");
  const options = previewWorkerOptions({
    assetsDirectory: "frontend/app/dist/ui-preview",
    bundlePath: "frontend/app/dist/ui-preview-worker/worker.js",
  });
  for (const key of [
    "services",
    "serviceBindings",
    "hyperdrives",
    "r2Buckets",
    "d1Databases",
    "kvNamespaces",
    "queues",
    "durableObjects",
    "workflows",
    "sendEmail",
    "bindings",
  ]) {
    assert.equal(options[key], undefined, `UI preview must not declare ${key}`);
  }
  assert.equal(options.assets.binding, "ASSETS");
  assert.equal(options.name, "meltiply-ui-preview");
});

test("native tracing is the only span pipeline across asynchronous boundaries", () => {
  const observabilityIndex = readFileSync(
    join(repositoryRoot, "packages/observability/src/index.ts"),
    "utf8",
  );
  const effectTracer = readFileSync(
    join(repositoryRoot, "packages/observability/src/effect-tracer.ts"),
    "utf8",
  );
  const relay = readFileSync(join(repositoryRoot, "workers/automation/src/outbox.ts"), "utf8");
  const api = readFileSync(join(repositoryRoot, "workers/api/src/index.ts"), "utf8");
  const automation = readFileSync(join(repositoryRoot, "workers/automation/src/index.ts"), "utf8");
  const providerHttp = readFileSync(join(repositoryRoot, "packages/providers/src/http.ts"), "utf8");
  const replyWorkflow = readFileSync(
    join(repositoryRoot, "workers/automation/src/messages.ts"),
    "utf8",
  );
  for (const [name, source] of [
    ["observability index", observabilityIndex],
    ["Effect tracer", effectTracer],
    ["outbox relay", relay],
    ["API entrypoint", api],
    ["automation entrypoint", automation],
    ["provider HTTP", providerHttp],
  ]) {
    assert.doesNotMatch(
      source,
      /exportOtlpSpan|OTLP_TRACES_ENDPOINT|otlp-payload/,
      `${name} must not reintroduce the hand-written OTLP exporter`,
    );
  }
  for (const [name, source, pattern] of [
    ["API entrypoint", api, /registerNativeTracing\(tracing\)/],
    ["automation entrypoint", automation, /registerNativeTracing\(tracing\)/],
    ["Effect tracer", effectTracer, /tracing\.startSpan\(options\.name\)/],
    ["Effect tracer", effectTracer, /tracing\.withActiveSpan/],
    ["outbox relay", relay, /withNativeSpan\(\s*"outbox\.relay"/],
    ["outbox relay upstream link", relay, /addNativeFollowsFromLink\(span, inherited\)/],
    ["provider HTTP", providerHttp, /headers\.set\("traceparent"/],
    ["reply workflow carrier", replyWorkflow, /traceparent: message\.traceparent/],
  ]) {
    assert.match(
      source,
      pattern,
      `${name} must use native spans or propagate the W3C trace carrier`,
    );
  }
});

test("public docs search uses the current static search hook", () => {
  const publicSrc = join(repositoryRoot, "frontend/public/src");
  const offenders = [];
  for (const file of collectSourceFiles(publicSrc)) {
    const source = readFileSync(file, "utf8");
    if (
      /\buseDocsSearch\b/.test(source) ||
      /\boramaStaticClient\b/.test(source) ||
      /\bstaticClient\b/.test(source)
    ) {
      offenders.push(relative(repositoryRoot, file));
    }
  }
  assert.match(
    readFileSync(join(repositoryRoot, "frontend/public/src/components/search.tsx"), "utf8"),
    /from "fumadocs-core\/search\/client"/,
  );
  assert.deepEqual(
    offenders,
    [],
    `Use fumadocs-core's useStaticSearch API instead of deprecated search clients: ${offenders.join(", ")}`,
  );
});

test("motion stays on the v14 line without deprecated animation APIs", () => {
  for (const manifestPath of ["frontend/app/package.json", "frontend/shared/package.json"]) {
    const manifest = JSON.parse(readFileSync(join(repositoryRoot, manifestPath), "utf8"));
    assert.match(
      manifest.dependencies.motion,
      /^[~^]?14\./,
      `${manifestPath} must keep motion below v15`,
    );
  }
  const lockfile = readFileSync(join(repositoryRoot, "bun.lock"), "utf8");
  for (const [packageName, version] of [
    ["motion", "14.14.0"],
    ["framer-motion", "14.14.0"],
    ["motion-dom", "14.14.0"],
    ["motion-utils", "14.7.0"],
  ]) {
    assert.ok(
      lockfile.includes(`"${packageName}": ["${packageName}@${version}"`),
      `bun.lock must resolve ${packageName}@${version}`,
    );
  }
  assert.doesNotMatch(lockfile, /"motion": \["motion@15\./, "motion must not float to v15");
  const offenders = [];
  for (const root of ["frontend/app/src", "frontend/shared", "frontend/public/src"]) {
    for (const file of collectSourceFiles(join(repositoryRoot, root))) {
      const source = readFileSync(file, "utf8");
      if (
        /from "framer-motion/.test(source) ||
        /\buseElementScroll\b/.test(source) ||
        /\buseViewportScroll\b/.test(source) ||
        /\buseInvertedScale\b/.test(source)
      ) {
        offenders.push(relative(repositoryRoot, file));
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `Use motion/react and current non-deprecated Motion APIs: ${offenders.join(", ")}`,
  );
});

test("analytics charts have no vendored chart exemptions", () => {
  assert.equal(
    existsSync(join(repositoryRoot, "frontend/app/src/components/evilcharts")),
    false,
    "vendored EvilCharts must stay deleted",
  );
  for (const file of [
    "vite.config.ts",
    "lint/knip.json",
    "lint/codebase-plugin.mjs",
    "lint/audit/ignore-patterns.ts",
    "frontend/app/src/lib/i18n.catalog.test.ts",
    "THIRD_PARTY_NOTICES.md",
  ]) {
    assert.doesNotMatch(
      readFileSync(join(repositoryRoot, file), "utf8"),
      /evilcharts/i,
      `${file} must not retain an EvilCharts exclusion or vendored notice`,
    );
  }
  assert.equal(
    readFileSync(join(repositoryRoot, "lint/codebase-plugin.mjs"), "utf8").includes(
      "vendoredPattern",
    ),
    false,
    "chart code must not have a blanket vendored lint exemption",
  );
});

test("router boundaries use redirects, route errors, and native preloading", () => {
  for (const file of ["frontend/app/src/routes/index.tsx", "frontend/app/src/routes/$.tsx"]) {
    const source = readFileSync(join(repositoryRoot, file), "utf8");
    assert.match(source, /beforeLoad: redirectToPosts/);
    assert.doesNotMatch(source, /<Navigate\b/, `${file} must redirect before render`);
  }
  for (const file of [
    "frontend/app/src/routes/_authenticated.tsx",
    "frontend/app/src/routes/_authenticated.posts.tsx",
    "frontend/app/src/routes/_authenticated.analytics.tsx",
    "frontend/app/src/routes/_authenticated.channels.tsx",
    "frontend/app/src/routes/_authenticated.queues.tsx",
    "frontend/app/src/routes/_authenticated.settings.tsx",
    "frontend/app/src/routes/channels/connect.tsx",
    "frontend/app/src/routes/device.tsx",
    "frontend/app/src/routes/invitations/accept.tsx",
  ]) {
    assert.match(
      readFileSync(join(repositoryRoot, file), "utf8"),
      /errorComponent,/,
      `${file} must keep errors inside its route boundary`,
    );
  }
  assert.equal(
    existsSync(join(repositoryRoot, "frontend/app/src/lib/preload-routes.ts")),
    false,
    "manual dashboard chunk preload maps must stay deleted",
  );
  const sidebar = readFileSync(
    join(repositoryRoot, "frontend/app/src/components/primitives/sidebar-nav.tsx"),
    "utf8",
  );
  assert.match(sidebar, /router\s*\.preloadRoute/);
  assert.match(
    readFileSync(
      join(repositoryRoot, "frontend/app/src/components/layout/frontend-error-boundary.tsx"),
      "utf8",
    ),
    /lazyRouteComponent[\s\S]*route-error/,
  );
  const routeError = readFileSync(
    join(repositoryRoot, "frontend/app/src/components/layout/route-error.tsx"),
    "utf8",
  );
  assert.match(routeError, /TranslationContext/);
  assert.doesNotMatch(routeError, /@\/lib\/i18n/);
  assert.doesNotMatch(sidebar, /dashboardRouteImports|preloadDashboardRoute/);
  const main = readFileSync(join(repositoryRoot, "frontend/app/src/main.tsx"), "utf8");
  assert.match(main, /defaultPreload: "intent"/);
  assert.match(main, /const queryClient = createAppQueryClient\(\)/);
  assert.match(main, /context: \{ queryClient \}/);
  assert.match(
    main,
    /<AppQueryProvider client=\{queryClient\}>[\s\S]*<RouterProvider router=\{router\} context=\{\{ queryClient \}\} \/>[\s\S]*<DevBox/,
  );
  assert.match(
    readFileSync(join(repositoryRoot, "frontend/app/src/routes/__root.tsx"), "utf8"),
    /createRootRouteWithContext<RouterAppContext>/,
  );
  const authenticatedRoute = readFileSync(
    join(repositoryRoot, "frontend/app/src/routes/_authenticated.tsx"),
    "utf8",
  );
  assert.match(authenticatedRoute, /ensureFreshAuthSession\(context\.queryClient\)/);
  assert.match(authenticatedRoute, /prefetchQuery\(brandProfilesQueryOptions/);
  assert.match(authenticatedRoute, /prefetchQuery\(\s*platformsQueryOptions/);
  assert.match(authenticatedRoute, /ensureQueryData\(currentUserQueryOptions/);
  const postsRoute = readFileSync(
    join(repositoryRoot, "frontend/app/src/routes/_authenticated.posts.tsx"),
    "utf8",
  );
  assert.match(postsRoute, /validateSearch/);
  assert.match(postsRoute, /loaderDeps/);
  assert.match(postsRoute, /prefetchInfiniteQuery\(\s*postsInfiniteQueryOptions/);
  assert.doesNotMatch(
    postsRoute,
    /await context\.queryClient\.(ensureInfiniteQueryData|fetchInfiniteQuery)/,
  );
  assert.match(
    readFileSync(join(repositoryRoot, "frontend/app/src/lib/redirects.ts"), "utf8"),
    /throw redirect\(\{ to: "\/posts", replace: true \}\)/,
  );
});

test("dashboard loading surfaces use one measured skeleton", () => {
  const files = [
    "frontend/app/src/components/channels/channels-view.tsx",
    "frontend/app/src/components/channels/channel-assignment.tsx",
    "frontend/app/src/components/analytics/analytics-view.tsx",
    "frontend/app/src/app/(dashboard)/queues/page.tsx",
    "frontend/app/src/app/(dashboard)/settings/page.tsx",
    "frontend/app/src/components/settings/publishing-preferences-section.tsx",
    "frontend/app/src/components/settings/audit-log-table.tsx",
  ];
  for (const file of files) {
    const source = readFileSync(join(repositoryRoot, file), "utf8");
    const measuredSource =
      file === "frontend/app/src/components/analytics/analytics-view.tsx"
        ? readFileSync(
            join(
              repositoryRoot,
              "frontend/app/src/components/analytics/analytics-loading-skeleton.tsx",
            ),
            "utf8",
          )
        : source;
    assert.match(
      measuredSource,
      /@meltiply\/ui\/measured-skeleton/,
      `${file} must use MeasuredSkeleton`,
    );
    assert.doesNotMatch(source, /@meltiply\/ui\/skeleton/, `${file} must not import Skeleton`);
  }
});

test("the hand-built skeleton stays retired", () => {
  const read = (path) => readFileSync(join(repositoryRoot, path), "utf8");
  assert.ok(
    !existsSync(join(repositoryRoot, "frontend/shared/src/components/ui/skeleton.tsx")),
    "draw loading states with MeasuredSkeleton, not a shared Skeleton block",
  );
  assert.ok(!("./skeleton" in JSON.parse(read("frontend/shared/package.json")).exports));

  const stylesheets = ["frontend/app/src", "frontend/shared"].flatMap((root) =>
    readdirSync(join(repositoryRoot, root), { recursive: true })
      .filter((entry) => entry.endsWith(".css") && !entry.split("/").includes("node_modules"))
      .map((entry) => `${root}/${entry}`),
  );
  const boot = "frontend/app/src/app/globals.css";
  assert.ok(stylesheets.includes(boot));
  for (const file of stylesheets) {
    const placeholders = [
      ...read(file).matchAll(/@keyframes\s+([\w-]*(?:pulse|shimmer|skeleton)[\w-]*)/g),
    ];
    assert.deepEqual(
      placeholders.map((match) => match[1]),
      file === boot ? ["ws-boot-pulse"] : [],
      `${file}: only the pre-JavaScript boot frame may animate a placeholder`,
    );
    if (file !== boot) assert.doesNotMatch(read(file), /ws-boot/, file);
  }

  const document = read("frontend/app/index.html");
  const used = new Set([...document.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(" ")));
  const styled = new Set([...read(boot).matchAll(/\.(ws-boot[\w-]*)/g)].map((match) => match[1]));
  assert.deepEqual(
    [...styled].filter((name) => !used.has(name)),
    [],
    "boot styles exist only for markup in index.html",
  );
});

test("jsdom resolves an undici version inside its declared range", () => {
  const lockfile = readFileSync(join(repositoryRoot, "bun.lock"), "utf8");
  const declared = lockfile.match(
    /"jsdom": \["jsdom@[^"]+"[\s\S]*?"undici": "(\^(\d+)\.(\d+)\.(\d+))"/,
  );
  const resolved =
    lockfile.match(/"jsdom\/undici": \["undici@([^"@]+)"/) ??
    lockfile.match(/^ {4}"undici": \["undici@([^"@]+)"/m);
  assert.ok(declared, "bun.lock must preserve jsdom's declared undici range");
  assert.ok(resolved, "bun.lock must contain an undici resolution available to jsdom");
  const [major, minor, patch] = resolved[1].split(".").map(Number);
  const [requiredMajor, requiredMinor, requiredPatch] = declared.slice(2).map(Number);
  assert.ok(
    major === requiredMajor &&
      (minor > requiredMinor || (minor === requiredMinor && patch >= requiredPatch)),
    `jsdom undici ${resolved[1]} does not satisfy ${declared[1]}`,
  );
});

test("the public site leaves the Node prerender environment unbundled in dev", async () => {
  const { default: config } = await import("../frontend/public/astro.config.mjs");
  const plugin = config.vite.plugins
    .flat()
    .find((candidate) => candidate.name === "meltiply:unbundled-node-prerender");

  assert.equal(plugin?.apply, "serve");
  assert.equal(plugin.enforce, "pre");
  assert.deepEqual(plugin.configEnvironment("prerender"), {
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  assert.equal(plugin.configEnvironment("ssr"), undefined);
});

test("local development runs on alchemy dev, not on wrangler", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => path && existsSync(join(repositoryRoot, path)));
  const read = (path) => readFileSync(join(repositoryRoot, path), "utf8");

  assert.deepEqual(
    tracked.filter((path) => /(?:^|\/)wrangler\.local[^/]*\.jsonc$/.test(path)),
    [],
    "add local settings to infra/alchemy/local-stack.ts, not to a Wrangler config",
  );
  assert.deepEqual(
    tracked
      .filter((path) => /(?:^|\/)package\.json$/.test(path))
      .filter((path) => /"[^"\n]*": "[^"\n]*\bwrangler (?:dev|types)\b/.test(read(path))),
    [],
    "start local services with scripts/cloudflare-local/dev-stack.sh",
  );
  const renameWarnings = /^scripts\/cloudflare-local\/doctor(?:\.test)?\.sh$/;
  assert.deepEqual(
    tracked
      .filter((path) => /^(?:\.env\.example|Makefile|\.github\/|scripts\/|frontend\/)/.test(path))
      .filter((path) => !renameWarnings.test(path) && read(path).includes("WRANGLER_DEV_")),
    [],
    "WRANGLER_DEV_* is not read any more; use the names in .env.example",
  );
  assert.ok(
    read(".dockerignore").split("\n").includes("**/.alchemy"),
    ".alchemy holds local secrets; keep it out of image build contexts",
  );
});

const testDoubleExportName = /^(?:Fake[A-Z]\w*|createFake\w+|create\w+Test)$/;
const remainingTestDoubleExports = new Set([
  "packages/reporting/src/index.ts:FakeDeliveryReceipt",
  "packages/reporting/src/index.ts:FakePendingReportRecord",
  "packages/reporting/src/index.ts:FakeReportingStore",
  "packages/reporting/src/index.ts:createFakeReportingRepository",
  "packages/reporting/src/index.ts:createReportingServiceTest",
  "packages/reporting/src/repository.ts:FakeDeliveryReceipt",
  "packages/reporting/src/repository.ts:FakePendingReportRecord",
  "packages/reporting/src/repository.ts:FakeReportingStore",
  "packages/reporting/src/repository.ts:createFakeReportingRepository",
  "packages/reporting/src/service.ts:createReportingServiceTest",
  "packages/storage/src/index.ts:createStorageServiceTest",
  "packages/storage/src/service.ts:createStorageServiceTest",
  "workers/api/src/effect/services/current-user.ts:createCurrentUserServiceTest",
  "workers/api/src/repositories/oauth-connection-repository.ts:FakeOAuthConnectionStore",
  "workers/api/src/repositories/oauth-connection-repository.ts:FakeOAuthPlatformAccount",
  "workers/api/src/repositories/oauth-connection-repository.ts:createFakeOAuthConnectionRepository",
  "workers/automation/src/effect/index.ts:createPublishQueueResolverTest",
  "workers/automation/src/effect/index.ts:createQueuePublisherTest",
  "workers/automation/src/effect/services.ts:createPublishQueueResolverTest",
  "workers/automation/src/effect/services.ts:createQueuePublisherTest",
  "workers/automation/src/repositories/outbox-repository.ts:FakeOutboxEvent",
  "workers/automation/src/repositories/outbox-repository.ts:FakeOutboxStore",
  "workers/automation/src/repositories/outbox-repository.ts:createFakeOutboxRepository",
  "workers/automation/src/repositories/usage-reconciliation-repository.ts:FakeUsageReconciliationStore",
  "workers/automation/src/repositories/usage-reconciliation-repository.ts:createFakeUsageReconciliationRepository",
]);

function testDoubleExports() {
  const found = [];
  for (const workspace of ["packages", "workers", "frontend"]) {
    for (const project of readdirSync(join(repositoryRoot, workspace))) {
      const sourceRoot = join(repositoryRoot, workspace, project, "src");
      if (!existsSync(sourceRoot)) continue;
      for (const file of collectSourceFiles(sourceRoot)) {
        const source = readFileSync(file, "utf8");
        const names = [
          ...Array.from(
            source.matchAll(
              /export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|class|interface|type)\s+(\w+)/g,
            ),
            (match) => match[1],
          ),
          ...Array.from(source.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)).flatMap((match) =>
            match[1].split(",").map((part) =>
              part
                .trim()
                .replace(/^type\s+/, "")
                .split(/\s+as\s+/)
                .pop(),
            ),
          ),
        ];
        for (const name of names) {
          if (name && testDoubleExportName.test(name)) {
            found.push(`${relative(repositoryRoot, file)}:${name}`);
          }
        }
      }
    }
  }
  return found.sort();
}

test("production src exports no new test doubles", () => {
  const found = testDoubleExports();
  assert.deepEqual(
    found.filter((entry) => !remainingTestDoubleExports.has(entry)),
    [],
    "Move fakes and create*Test helpers into test-support/ or test/",
  );
  assert.deepEqual(
    [...remainingTestDoubleExports].filter((entry) => !found.includes(entry)),
    [],
    "Remove relocated test doubles from remainingTestDoubleExports",
  );
});
