# 0007: React Router framework mode evaluation — no-go

## Status

No-go (2026-12, issue `#176`). The prototype was removed; no framework-mode code remains. The app stays a TanStack Router SPA served as static assets behind the existing frontend Worker, on React 19 (ADR 0006).

## Context

Issue `#176` asks for an evidence-based evaluation of React Router v8 framework mode on Cloudflare Workers: one real route server-rendered through the Cloudflare Vite plugin with its loader running server-side, measured against the SPA baseline (time to first meaningful paint and interaction on cold sign-in and warm Posts, Worker CPU, auth-cookie and API-proxy behavior, telemetry relay, public-path cookie stripping, self-host feasibility). The runtime decision (`#139`, ADR 0006) is settled.

The prototype used React Router `8.5.4` framework mode (`ssr: true`) with `@cloudflare/vite-plugin` `1.70.2` (`viteEnvironment: { name: "ssr" }`) under vite-plus/rolldown. It rendered the real sign-in route (`SignInRoute`: `AuthBoundary` + `SignInForm`) inside the real providers from `main.tsx` (theme, i18n, query client), with a server loader fetching `/api/auth/setup-status` and forwarding the request `Cookie` header. A Worker wrapper routed `/sign-in` document requests to the framework handler and delegated everything else to the existing `src/worker.ts` fetch, so proxying, cookie stripping, and telemetry exercised the current code.

## Measurements

Local workerd (Miniflare via `vp preview`) on this machine, mock API on loopback, warm medians. The seeded-stack Playwright harness was not run: no stack was listening and starting one is out of scope for a scoped run on this shared machine, so journey budgets (cold sign-in elapsed, warm Posts, composer typing, long tasks) are **not** claimed for either runtime; the proxies below are what was measured.

|                               | SPA (current)                             | Framework spike                                    |
| ----------------------------- | ----------------------------------------- | -------------------------------------------------- |
| Document TTFB (warm median)   | ~7 ms                                     | ~10 ms (first request 71 ms)                       |
| Document bytes                | 11,088 (static HTML, boot-frame skeleton) | 25,656 (SSR HTML)                                  |
| First-paint content           | Hand-built boot-frame skeleton            | Loading skeleton only — no form fields in the HTML |
| Initial JS for sign-in (gzip) | 173,186 B (22 files)                      | 189,550 B (9 files, +9.4%)                         |
| Worker time per document      | None (static assets)                      | 5–9 ms warm (median ~6 ms)                         |
| Server bundle                 | —                                         | 1,014,945 B gzip, 23 files                         |
| Setup-status data             | Fetched client-side after hydration       | In the HTML from a 6 ms server loader              |

The decisive observation is the first-paint row: `AuthBoundary` renders a loading skeleton until the client session resolves, so SSR produced the same skeleton the SPA's static boot frame already paints — at higher TTFB, 2.3× the document bytes, and more hydration JS, with form interaction still gated on client JS, the session fetch, and the setup-status fetch. Capturing the loader's benefit (setup-status in the first response, 6 ms) would require restructuring the auth/i18n providers around server data and query dehydration, which is the actual migration cost this evaluation was meant to size. Authenticated routes (`_authenticated` loader prefetches via the client QueryClient today) would additionally need server-side session validation per document request, forfeiting static edge caching.

Verified through the prototype Worker:

- **Auth cookies:** the loader forwarded the request `Cookie` header to the API verbatim (mock API log shows `better-auth.session_token` arriving); loader data (`deploymentMode`, `initialized`, `loaderMs`, status) was present in the SSR HTML.
- **API proxy + public-path stripping:** `GET /api/v1/posts` through the wrapper reached the mock with the `better-auth` cookie stripped and other cookies intact (existing `proxyApiRequest` logic, reused by delegation).
- **Telemetry relay:** `POST /__frontend-telemetry` returned 204 through the wrapper and the authenticated diagnostic relay POST arrived at the mock API.

Migration friction encountered while building the spike, each a real cost in vite-plus/rolldown: the framework `appDirectory` root change broke Tailwind/PostCSS resolution for the real `globals.css`; a Worker entry importing `build/server/index.js` did not resolve under parallel environment builds (the `virtual:react-router/server-build` import was required); `run_worker_first` is rejected without a Worker `main`; React Router v8 loaders require the new typed `RouterContextProvider`/`createContext` wiring instead of TanStack-style loader context.

**Self-host feasibility (by inspection, container not run):** `scripts/selfhost/build.mjs` bundles `src/worker.ts` and copies `dist/client` into the app output, and `scripts/selfhost/runtime.mjs` serves those bundles under Miniflare/workerd with an `ASSETS` binding. A framework server bundle is a standard Worker bundle, so the same workerd runtime could serve it — no new container runtime is needed — but the build pipeline expects the single-entry worker plus static client directory, document requests would move from static files to per-request workerd CPU inside the user's container, and the wrapper routing above would have to be productized in `src/worker.ts` and the self-host build.

## Decision

No-go. On the one real route measured, server rendering buys a 6 ms loader saving and loses on every user-visible axis: slower first byte than the static boot frame, identical first-paint content (skeleton), more hydration JS, per-request Worker CPU for documents, and a server bundle over 1 MB gzip — before counting the provider-restructuring and router migration (every route, search-param, and code-splitting pattern in ADR 0006's settled stack) that adoption would require.

Revisit only if the provider architecture becomes server-data-driven for other reasons, or a public route whose content is genuinely server-renderable (none of the current routes qualify: `/` redirects, `/sign-in` is session-gated, everything else is authenticated) becomes the first paint that matters.

## Acceptance criteria (issue #176)

- One route server-rendered on Workers with a server-side loader: **met by the prototype** (sign-in route, setup-status loader; removed with this decision).
- Performance harness measurements vs SPA baseline: **partially met** — TTFB, document bytes, initial JS, Worker duration, and loader time recorded above from local workerd; the seeded-stack Playwright budgets were not run and are not claimed.
- Auth cookies, API proxying, telemetry relay, public-path cookie stripping verified: **met through the wrapper** (cookie forwarding, stripping, and relay observed at the mock API); authenticated-route SSR session handling assessed by inspection only.
- Self-host feasibility assessed: **partially met**: assessed by inspection only (same workerd/Miniflare runtime; build and serving pipeline changes enumerated above); the issue asked for a container assessment and no container was run.
- ADR records go/no-go; no prototype code remains: **met** — this ADR, prototype deleted.

## Verification

- Spike production build (`vp build` with the framework + Cloudflare plugins): succeeds; server and client bundles measured above.
- Local `vp preview` (workerd) against a loopback mock API: 10 warm `/sign-in` requests, proxy-strip and telemetry requests — results quoted above; mock request log retained outside the repo during evaluation.
- Baseline SPA `vp build --mode production` + preview on the same machine for the left column.
- Not checked: Playwright journey budgets under either runtime in this evaluation, warm-Posts SSR (would need authenticated loaders), browser interaction timing/hydration cost beyond byte counts, a self-host container run, and any live Cloudflare deployment.
