# Meltiply product application

React/Vite SPA with React Router, served by a Cloudflare Worker. It consumes
[@meltiply/contracts](../../packages/contracts/README.md) for API contracts and
`@meltiply/ui` in `frontend/shared/` for the canonical controls, palette, fonts,
icons, dialogs, feedback, loading states, and animation recipes. The public site/docs use Astro.

## UI implementation

Extend the canonical `@meltiply/ui` components in `frontend/shared/` and existing feature
compositions rather than cloning controls.

`MeasuredSkeleton` from `@meltiply/ui/measured-skeleton` draws every loading state. Pass
it a static sample of the real layout and render it only while loading, never around
loaded data. The one exception is the boot frame in `index.html` with its `.ws-boot*`
styles, which paints before any script runs. The [publishing guide](../public/content/docs/publishing.mdx#weekly-queues) owns
weekly Queue allocation, DST, and historical-membership semantics.

## Local development

From the repository root:

```bash
make setup
make dev
```

Use the app URL printed by the launcher; a published tunnel becomes the canonical
origin. `/api/*` is proxied to the API Worker. All local services read the root
`.env`; see [the root quickstart](../../README.md#get-started) for setup,
fixture logins, and public-tunnel controls.

For app-only iteration against an existing backend, run `make frontend-boot`.
For a built Worker preview, run `make frontend-build` followed by
`make frontend-preview`.

### Authentication and configuration

Better Auth keeps the HttpOnly session cookie on `/api/auth`. The app exchanges
it for an in-memory bearer JWT used on `/api/v1`; the session cookie is not an
API credential. Each protected request also checks that the JWT's session is
live and belongs to the active workspace member. The API resolves `x-workspace-id`
through workspace membership.

`/sign-in` owns first-run setup, owner sign-in, email verification recovery,
password reset, and optional authenticator challenges. Setup requires the
API-only `AUTH_SETUP_SECRET` and closes permanently when the single owner exists.
There is no separate public registration route. **Settings → Security** on desktop
and mobile provides password changes and complete authenticator enrollment,
backup-code replacement, and disabling with password reauthentication.

The [cookie policy](https://meltiply.com/docs/cookies) governs optional
functional preferences and browser-local draft/upload recovery. Until functional
consent is accepted, these convenience values are neither read nor persisted;
authentication and server-backed Posts and uploads remain available. Declining
consent must not block composer initialization. Switching the collection's Brand
Profile filter leaves an open composition untouched; opening a different Post —
or a composition whose owner changes — abandons the previous composition and
cancels its in-flight uploads. A theme
selected on the landing page or docs follows links into the app without granting
storage consent. The app loads palette CSS before first paint and preserves
transferred intent through hydration and an initial cookie rejection. Actual
consent withdrawal returns to the device palette.
See the cookie policy for persistence rules.

`APP_URL` is the canonical dashboard/API origin, without a path, query, or fragment.
The browser uses it when configured and otherwise uses the page origin. `/api/*`
is proxied by the frontend Worker; no separate browser API URL is required.
Backend secrets belong only in protected Worker configuration, never browser variables.
Local mail is simulated in development output; signup success does not prove
email delivery. Deployed sign-in requires verified email.

Managed releases deploy this Worker through the Alchemy release CLI, not a separate manual
frontend deployment. The Alchemy stack (`infra/alchemy/frontends.ts`) declares the Worker
name, the `API` service binding, and the SPA/Worker-first asset routing, and builds the app
with Vite. Local and standalone builds use the Cloudflare Vite plugin configuration declared
inline in [`vite.config.ts`](vite.config.ts), which selects the local, staging, or production
shape from `CLOUDFLARE_ENV`. Built assets stay in `dist/client`. The `API` binding and
SPA/Worker-first asset routing are the same in both paths.

## Verification

Run the app completion gate from the repository root:

```bash
bun run --filter frontend-app check
```

The workspace [package.json](package.json) defines focused checks, formatting,
binding generation, builds, and deployment scripts. Use it instead of maintaining
a second command inventory here.

### Browser journeys

```bash
make frontend-e2e-install
make frontend-test-e2e
```

The default Playwright run uses a production frontend build with the real local
API and PostgreSQL. Keep Playwright and its browser image/cache revisions aligned;
reinstall the browser after upgrading Playwright.

Local journeys sign in as the seeded owner rather than registering more users.
The isolated-workspace helper resets that owner's domain fixtures only on the
guarded loopback test database; never point it at shared or production data.
Set `MELTIPLY_DATABASE_TEST_ADMIN_URL` explicitly to that disposable database's
admin connection URL before running local journeys; there is no reset fallback.
The [production-image owner journey](e2e/selfhost-auth-smoke.mjs) instead exercises
an empty installation, real SMTP capture, verification, recovery, and 2FA.
Workspace sign-out steps open **Account menu → Sign out**; the separate button in
Settings → Account is not a persistent sidebar footer control. Both browser
journeys must follow the canonical menu entry when leaving the Posts surface.

Publication and channel-scoped composer journeys require the controlled-Provider
acceptance backend and are excluded from the default run:

```bash
MELTIPLY_E2E_ACCEPTANCE=1 make frontend-test-e2e
```

Acceptance entries expose fixture routes that production entries do not.
`MELTIPLY_E2E_PUBLICATION=1` selects the same mode. Set
`MELTIPLY_E2E_REUSE_SERVERS=1` only when the corresponding backend and production
frontend preview already run; a development server is not equivalent.
See [playwright.config.ts](playwright.config.ts) for project selection and server
startup, and [e2e/](e2e/) for journey requirements.

For a deployed staging smoke, provide both an origin and an externally created
Playwright storage-state file containing its Better Auth session cookie:

```bash
STAGING_E2E_BASE_URL=https://frontend.staging.meltiply.com \
STAGING_E2E_STORAGE_STATE=./.secrets/better-auth-staging-storage.json \
make frontend-test-e2e
```

The smoke verifies the Posts and Channels route controls and exercises Channels
search/reset without creating business data. Page-heading copy is not a readiness
contract.

Keep session state outside version control. Optional metrics delivery requires
an explicit `MELTIPLY_E2E_PUSHGATEWAY_URL`; without it, nothing is pushed.

## Deployment

The application's Cloudflare configuration lives in [`vite.config.ts`](vite.config.ts)
(inline Cloudflare plugin configuration for local and standalone builds) and in the Alchemy
stack under `infra/alchemy` for deployed environments. Use the workspace's explicit
staging/production build scripts: they select the same `CLOUDFLARE_ENV` for Vite and the
plugin configuration, keeping the built bundle and deployment environment aligned. `APP_URL`
is the only public application origin; the browser can use its page origin when it is omitted.
