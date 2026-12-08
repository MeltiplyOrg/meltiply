import { fileURLToPath } from "node:url";

import codebasePlugin from "./codebase-plugin.mjs";
import { RuleTester } from "./rule-tester.mjs";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const ruleTester = new RuleTester({ cwd: repositoryRoot });
const workerFile = `${repositoryRoot}workers/api/src/example.ts`;
const componentFile = `${repositoryRoot}frontend/app/src/components/example.tsx`;
const rule = (name) => codebasePlugin.rules[name];

ruleTester.run("meltiply/no-chained-type-assertions", rule("no-chained-type-assertions"), {
  valid: [
    { code: "const value = input as unknown;", filename: workerFile },
    { code: "const value = input as Record<string, string>;", filename: workerFile },
    { code: "const value = (input as unknown) satisfies unknown;", filename: workerFile },
    { code: "const value = ({ id: 1 } as const) as const;", filename: workerFile },
  ],
  invalid: [
    {
      code: "const env = { DB: 1 } as unknown as ApiWorkerEnv;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    ...[
      "const value = ((input as First)) as Second;",
      "const value = <Second>(<First>input);",
      "const value = (<First>input) as Second;",
      "const value = input as First as Second as Third;",
      "const value = ({ id: 1 } as const) as Record<string, string>;",
    ].map((code) => ({ code, filename: workerFile, errors: [{ messageId: "restricted" }] })),
  ],
});

ruleTester.run("meltiply/no-promise-sleep", rule("no-promise-sleep"), {
  valid: [
    { code: "await vi.advanceTimersByTimeAsync(10_000);", filename: componentFile },
    {
      code: "const pending = new Promise(resolve => { release = resolve; });",
      filename: componentFile,
    },
    { code: "setTimeout(onIdle, 100);", filename: componentFile },
  ],
  invalid: [
    ...[
      "await new Promise(resolve => setTimeout(resolve, 11_000));",
      "await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 11_000)); });",
      "vi.useFakeTimers({ toFake: ['Date'] }); it('other test', async () => { await new Promise(resolve => setTimeout(resolve, 11_000)); });",
      "vi.useFakeTimers(); const sleep = new Promise(resolve => { return globalThis.setTimeout(resolve, 100); });",
    ].map((code) => ({ code, filename: componentFile, errors: [{ messageId: "restricted" }] })),
  ],
});

ruleTester.run(
  "meltiply/no-error-message-classification",
  rule("no-error-message-classification"),
  {
    valid: [
      { code: "if (cause instanceof TokenCiphertextError) handle();", filename: workerFile },
      { code: "if (labels.includes('verify')) handle();", filename: workerFile },
      { code: "const text = cause.message;", filename: workerFile },
    ],
    invalid: [
      {
        code: "if (error.message.includes('unknown key')) handle();",
        filename: workerFile,
        errors: [{ messageId: "restricted" }],
      },
      {
        code: "if (message.toLowerCase().includes('verify')) handle();",
        filename: workerFile,
        errors: [{ messageId: "restricted" }],
      },
      {
        code: "if (cause.message.toLowerCase().startsWith('timeout')) handle();",
        filename: workerFile,
        errors: [{ messageId: "restricted" }],
      },
      {
        code: "if (/rate limit/.test(cause.message)) handle();",
        filename: workerFile,
        errors: [{ messageId: "restricted" }],
      },
    ],
  },
);

ruleTester.run("meltiply/prefer-error-message-helper", rule("prefer-error-message-helper"), {
  valid: [
    { code: "const message = errorMessage(cause, 'Failed');", filename: workerFile },
    { code: "const value = cause instanceof Error ? cause : null;", filename: workerFile },
  ],
  invalid: [
    {
      code: "const message = cause instanceof Error ? cause.message : 'Failed';",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-platform-roster-literal", rule("no-platform-roster-literal"), {
  valid: [
    { code: "const pair = ['tiktok', 'youtube'];", filename: workerFile },
    { code: "const icons = [['tiktok', 'tiktok'], ['youtube', 'youtube']];", filename: workerFile },
    {
      code: "export const PLATFORM_IDS = ['tiktok', 'youtube', 'instagram', 'facebook', 'threads'];",
      filename: `${repositoryRoot}packages/domain/src/index.ts`,
    },
  ],
  invalid: [
    {
      code: "const platforms = ['tiktok', 'youtube', 'instagram', 'facebook', 'threads'];",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const order = ['facebook', 'instagram', 'threads'];",
      filename: componentFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-sql-conditional-fragment", rule("no-sql-conditional-fragment"), {
  valid: [
    { code: "client.query(`SELECT 1 FROM t WHERE id = $1`, [id]);", filename: workerFile },
    { code: "client.query(lock ? lockedSql : plainSql, [id]);", filename: workerFile },
    { code: "client.query(`SELECT ${columns} FROM t`, []);", filename: workerFile },
  ],
  invalid: [
    {
      code: "client.query(`SELECT * FROM t WHERE id ${lock ? 'FOR UPDATE' : ''}`);",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "query(`SELECT * FROM t ${archived && 'WHERE deleted_at IS NOT NULL'}`);",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-codepoint-spread-length", rule("no-codepoint-spread-length"), {
  valid: [
    { code: "const count = codePointLength(text);", filename: workerFile },
    { code: "const count = [...a, ...b].length;", filename: workerFile },
    { code: "const count = text.length;", filename: workerFile },
  ],
  invalid: [
    {
      code: "const count = [...text].length;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-json-parse-cast", rule("no-json-parse-cast"), {
  valid: [
    { code: "const parsed = JSON.parse(raw) as unknown;", filename: workerFile },
    { code: "const parsed: unknown = JSON.parse(raw);", filename: workerFile },
  ],
  invalid: [
    {
      code: "const parsed = JSON.parse(raw) as Partial<DevBoxState>;",
      filename: componentFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-time-derived-key", rule("no-time-derived-key"), {
  valid: [
    { code: "const entry = { key: `upload-${crypto.randomUUID()}` };", filename: componentFile },
    { code: "const label = `saved-${Date.now()}`;", filename: componentFile },
  ],
  invalid: [
    {
      code: "const entry = { key: `upload-${Date.now()}-${file.name}` };",
      filename: componentFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const row = <li key={`row-${Date.now()}`} />;",
      filename: componentFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-history-comments", rule("no-history-comments"), {
  valid: [
    { code: "// Pools are reused per connection string.\nconst a = 1;", filename: workerFile },
    { code: "/** Lease claims are single-flight. */\nconst b = 2;", filename: workerFile },
  ],
  invalid: [
    {
      code: "// Deployed isolates retain pools (AUD-044).\nconst a = 1;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "/* Compatibility for issue #256 rows. */\nconst b = 2;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

const packageFile = `${repositoryRoot}packages/domain/src/example.ts`;
const scriptFile = `${repositoryRoot}scripts/ci/example.mjs`;

ruleTester.run("meltiply/no-export-star", rule("no-export-star"), {
  valid: [{ code: "export { a, type B } from './a';", filename: packageFile }],
  invalid: [
    { code: "export * from './a';", filename: packageFile, errors: [{ messageId: "restricted" }] },
  ],
});

ruleTester.run("meltiply/no-jsdoc-type-tags", rule("no-jsdoc-type-tags"), {
  valid: [
    { code: "/** Encrypts a token for storage. */\nexport function f() {}", filename: packageFile },
  ],
  invalid: [
    {
      code: "/**\n * Encrypts.\n * @param value - Plain text.\n */\nexport function f(value) {}",
      filename: packageFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "/** @returns {string} */\nfunction f() {}",
      filename: scriptFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run(
  "meltiply/no-doc-comment-outside-package-contract",
  rule("no-doc-comment-outside-package-contract"),
  {
    valid: [
      {
        code: "/** Encrypts a token for storage. */\nexport function f() {}",
        filename: packageFile,
      },
      {
        code: "export interface Options {\n  /** Signing region. */\n  region?: string;\n}",
        filename: packageFile,
      },
      {
        code: "/** Generated schema doc. */\ninterface Schema { a: string }",
        filename: `${repositoryRoot}packages/contracts/src/generated/schema.ts`,
      },
      { code: "/** @license MIT */\nconst a = 1;", filename: workerFile },
      { code: "// Vendor rejects batches above 50 items.\nconst a = 1;", filename: workerFile },
    ],
    invalid: [
      {
        code: "/** Loads the user. */\nexport function f() {}",
        filename: workerFile,
        errors: [{ messageId: "restricted" }],
      },
      {
        code: "/** Internal helper. */\nfunction f() {}",
        filename: packageFile,
        errors: [{ messageId: "restricted" }],
      },
      {
        code: "export function f() {\n  /** Narration inside body. */\n  const x = 1;\n  return x;\n}",
        filename: packageFile,
        errors: [{ messageId: "restricted" }],
      },
    ],
  },
);

ruleTester.run("meltiply/no-banner-comments", rule("no-banner-comments"), {
  valid: [
    { code: "// Vendor rejects batches above 50 items.\nconst a = 1;", filename: workerFile },
  ],
  invalid: [
    {
      code: "// ---------------------------------\nconst a = 1;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "// ===== Helpers =====\nconst a = 1;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-commented-out-code", rule("no-commented-out-code"), {
  valid: [
    { code: "// Vendor rejects batches above 50 items.\nconst a = 1;", filename: workerFile },
    { code: "// prettier-ignore\nconst a = 1;", filename: workerFile },
  ],
  invalid: [
    {
      code: "// const legacy = load();\nconst a = 1;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "// await client.query(sql);\nconst a = 1;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-sql-date-column", rule("no-sql-date-column"), {
  valid: [
    {
      code: "client.query(`SELECT (at AT TIME ZONE 'UTC')::date::text AS day FROM t`);",
      filename: workerFile,
    },
    { code: "client.query(`SELECT $1::date FROM t`);", filename: workerFile },
  ],
  invalid: [
    {
      code: "client.query(`SELECT date_trunc('day', at)::date AS day FROM t`);",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const fragment = 'SELECT at::date as day';",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-workerd-fs-module-cache", rule("no-workerd-fs-module-cache"), {
  valid: [
    {
      code: "import { defineConfig } from 'vite-plus'; export default defineConfig({ test: { fsModuleCache: true } });",
      filename: `${repositoryRoot}frontend/app/vitest.config.ts`,
    },
    {
      code: "import { cloudflareTest } from '@cloudflare/vitest-plugin'; export default { test: { clearMocks: false } };",
      filename: `${repositoryRoot}workers/state/vitest.config.ts`,
    },
  ],
  invalid: [
    {
      code: "import { cloudflareTest } from '@cloudflare/vitest-plugin'; export default { test: { fsModuleCache: true } };",
      filename: `${repositoryRoot}workers/state/vitest.config.ts`,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-session-advisory-lock", rule("no-session-advisory-lock"), {
  valid: [
    {
      code: "client.query('SELECT pg_advisory_xact_lock($1)', [key]);",
      filename: workerFile,
    },
    {
      code: "client.query(`SELECT pg_try_advisory_xact_lock($1)`, [key]);",
      filename: workerFile,
    },
  ],
  invalid: [
    {
      code: "client.query('SELECT pg_advisory_lock($1)', [key]);",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "client.query(`SELECT pg_try_advisory_lock($1)`, [key]);",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-throw-in-effect-gen", rule("no-throw-in-effect-gen"), {
  valid: [
    {
      code: "Effect.gen(function* () { return yield* Effect.fail(new Error('bad')); });",
      filename: workerFile,
    },
    {
      code: "Effect.gen(function* () { const fn = () => { throw new Error('inner'); }; return fn; });",
      filename: workerFile,
    },
  ],
  invalid: [
    {
      code: "Effect.gen(function* () { throw new Error('defect'); });",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-worker-effect-run", rule("no-worker-effect-run"), {
  valid: [
    {
      code: "Effect.runPromiseExit(program);",
      filename: `${repositoryRoot}workers/automation/src/effect/boundary.ts`,
    },
    {
      code: "Effect.runPromiseExit(program);",
      filename: `${repositoryRoot}workers/state/src/index.ts`,
    },
    {
      code: "Effect.runPromise(program);",
      filename: `${repositoryRoot}workers/state/src/selfhost.ts`,
    },
    {
      code: "Effect.runPromiseExit(program);",
      filename: `${repositoryRoot}workers/api/src/effect/runtime.ts`,
    },
    {
      code: "Effect.runPromise(program);",
      filename: `${repositoryRoot}workers/automation/test/worker.test.ts`,
    },
  ],
  invalid: [
    {
      code: "Effect.runPromise(program);",
      filename: `${repositoryRoot}workers/automation/src/distribution.ts`,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "Effect.runPromise(program);",
      filename: `${repositoryRoot}workers/api/src/post-service.ts`,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "Effect.runSync(program);",
      filename: `${repositoryRoot}packages/domain/src/helper.ts`,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/require-effect-try-catch", rule("require-effect-try-catch"), {
  valid: [
    {
      code: "Effect.try({ try: () => JSON.parse(raw), catch: () => new InvalidRequestError() });",
      filename: workerFile,
    },
    {
      code: "Effect.tryPromise({ try: () => fetchItem(), catch: () => new StorageUnavailableError() });",
      filename: workerFile,
    },
  ],
  invalid: [
    {
      code: "Effect.try(() => JSON.parse(raw));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "Effect.tryPromise(() => fetchItem());",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "Effect.tryPromise({ try: () => fetchItem() });",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-motion-mode-branch", rule("no-motion-mode-branch"), {
  valid: [
    {
      code: "const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;",
      filename: `${repositoryRoot}frontend/app/src/components/example.tsx`,
    },
  ],
  invalid: [
    {
      code: "const motionMode = 'reduced';",
      filename: `${repositoryRoot}frontend/app/src/components/example.tsx`,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "export function MotionModeProvider() { return null; }",
      filename: `${repositoryRoot}frontend/shared/src/motion.tsx`,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-error-type-assertion", rule("no-error-type-assertion"), {
  valid: [
    {
      code: "if (cause instanceof TerminalJobError) expect(cause.code).toBe('bad');",
      filename: workerFile,
    },
  ],
  invalid: [
    {
      code: "expect((error as TerminalJobError).code).toBe('bad');",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const err = cause as ProviderAdapterError;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-instanceof-promise", rule("no-instanceof-promise"), {
  valid: [
    {
      code: "const isThenable = typeof Reflect.get(value, 'then') === 'function';",
      filename: workerFile,
    },
    {
      code: "if (cause instanceof CoreApiError) handle();",
      filename: workerFile,
    },
  ],
  invalid: [
    {
      code: "if (result instanceof Promise) await result;",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-bare-host-substring", rule("no-bare-host-substring"), {
  valid: [
    {
      code: "const allowed = hostname === 'cloudflareaccess.com' || hostname.endsWith('.cloudflareaccess.com');",
      filename: scriptFile,
    },
    {
      code: "const api = String(url).startsWith('https://api.cloudflare.com/');",
      filename: scriptFile,
    },
    {
      code: "const internal = value.includes('cloudflareaccess.com');",
      filename: scriptFile,
    },
  ],
  invalid: [
    {
      code: "const blocked = location.includes('cloudflareaccess.com');",
      filename: scriptFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const blocked = redirectUrl.toLowerCase().endsWith('cloudflareaccess.com');",
      filename: scriptFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const blocked = response.headers.get('location').includes('cloudflareaccess.com');",
      filename: scriptFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-naive-redirect-prefix", rule("no-naive-redirect-prefix"), {
  valid: [
    {
      code: "const safe = sameOriginPath(candidate, origin);",
      filename: componentFile,
    },
    {
      code: "const ok = value.startsWith('/');",
      filename: componentFile,
    },
  ],
  invalid: [
    {
      code: "const safe = target.startsWith('/') && !target.startsWith('//');",
      filename: componentFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/require-schema-routes", rule("require-schema-routes"), {
  valid: [
    {
      code: "registerQuery(app, contract.listPosts, (_c, _params, query) => listPosts(query));",
      filename: workerFile,
    },
    {
      code: "registerMutation(app, contract.createPost, (_c, { body }) => createPost(body));",
      filename: workerFile,
    },
    {
      code: "const accept = c.req.header('Accept');",
      filename: workerFile,
    },
    {
      code: "const cached = cache.get('/api/v1/posts');",
      filename: workerFile,
    },
    {
      code: "app.on('GET', '/api/v1/posts', (c) => c.req.json());",
      filename: `${repositoryRoot}workers/api/src/contract/register.ts`,
    },
    {
      code: "app.get('/api/v1/health', (c) => c.json({ status: 'ok' })); app.all('/api/auth/*', (c) => auth.handler(c.req.raw)); app.use('/api/v1/*', middleware);",
      filename: `${repositoryRoot}workers/api/src/app.ts`,
    },
    {
      code: "app.use('/api/v1/*', async (_c, next) => { await next(); });",
      filename: `${repositoryRoot}workers/api/src/core-routes.ts`,
    },
    {
      code: "app.get(`${PROVIDER_MEDIA_ROUTE_PREFIX}*`, (c) => c.req.query('expires'));",
      filename: `${repositoryRoot}workers/api/src/routes/assets.ts`,
    },
  ],
  invalid: [
    {
      code: "app.post('/api/v1/posts', (c) => c.json({ ok: true }));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "app.post('/operator/v1/distributions/1/reconciliation', (c) => c.json({ ok: true }));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "router.get('/api/v1/items', (c) => c.json({ ok: true }));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const body = await c.req.json();",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const id = c.req.param('id');",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const limit = c.req.query('limit');",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const raw = await c.req.raw.json();",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "app.get('/api/v1/health', (c) => c.json({ ok: true }));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const req = c.req; const body = await req.json();",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const raw = c.req.raw; const body = await raw.text();",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const body = await c.req['json']();",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "app.use('/api/v1/manual', async (c) => c.json({ ok: true }));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "app.route('/api/v1/manual', subApp);",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
    {
      code: "const path = '/api/v1/manual'; app.post(path, async (c) => c.json({ ok: true }));",
      filename: workerFile,
      errors: [{ messageId: "restricted" }],
    },
  ],
});

ruleTester.run("meltiply/no-raw-api-binding", rule("no-raw-api-binding"), {
  valid: [
    {
      code: "const system = env.DB_SYSTEM;",
      filename: `${repositoryRoot}workers/api/src/bindings.ts`,
    },
    { code: "const { system } = yield* Database;", filename: workerFile },
    { code: "const secret = env.BETTER_AUTH_SECRET;", filename: workerFile },
    { code: "const bindings = { MAIL: sender };", filename: workerFile },
  ],
  invalid: [
    "const system = c.env.DB_SYSTEM;",
    "const bucket = env['ASSETS'];",
    "const sender = env.MAIL?.send;",
    "const { OAUTH_STATE } = env;",
    "const relay = ({ AUTOMATION: binding }) => binding;",
  ].map((code) => ({ code, filename: workerFile, errors: [{ messageId: "restricted" }] })),
});
