# CI checks

[The workflow](../.github/workflows/ci.yml) runs on default-branch pushes, pull requests,
and manual dispatch on ephemeral `ubuntu-24.04` runners. Actions use version tags, not
commit hashes.

## Quality gate

- `changes`: select application and image lanes from changed paths.
- `baseline`: full-history secret scan, documentation checks, routing regressions;
  always runs.
- `frontend-fast`: app formatting, types, bindings, lint, coverage, production build,
  public-site checks.
- `cloudflare-fast`: contracts, package/Worker types, tests and builds,
  `check:fast` (Worker bindings, types, strict lint, dead code, formatting, spelling,
  documentation), PostgreSQL integration.
- `cloudflare-tooling`: Node tooling suites, shell lifecycle and release regressions,
  supply-chain/SBOM policy, costs.
- `frontend-performance`: production publishing journey budgets and a browser check
  that saves and reloads publishing preferences, including multiple email recipients.
  Traces and JSON reports are retained.
- `slop-gate`: whenever an application lane is selected, runs parallel audits.
  `rules` and `deps` fail on any finding. `new:code` and `new:slop` fail only when a
  rule's count in a file grows past the merge base, so moving old code into a new file
  counts as new.
- `selfhost-images`: when image inputs change, build all three images for amd64 and
  ARM64 on native runners and smoke the exact artifacts. Nothing is published.
- `ci-gate`: requires baseline and every selected lane; rejects failures or cancellations.

Lanes run independently after routing. Docs-, PR-template-, and skill-only PRs run
baseline and the final gate without installing dependencies. The router
([`github-routing.mjs`](../scripts/ci/github-routing.mjs)) reads
[`github-paths.json`](../scripts/ci/github-paths.json). Default-branch pushes compare
the previous commit; pull requests compare against their merge base. Manual runs and
unavailable ancestry select every lane.

Jobs use the Node.js and Bun versions pinned by
[`install-workspace`](../.github/actions/install-workspace/action.yml) against
disposable Docker PostgreSQL with fixture-only credentials. Tokens have read-only
repository access, checkouts retain no credentials, and no deployment secrets are
supplied. Never execute contributor code through `pull_request_target` or persistent
self-hosted runners.

The Cloudflare lane's `bun run contract:check` compares PRs with their merge base
and, when available, the latest reachable contract release. Breaking spans need a
fresh exact-change review token in one changelog bullet; missing initial-release
baselines are reported explicitly. See the
[contract upgrade procedure](../packages/contracts/README.md).

`bun run test:tooling` includes lint diagnostic regressions and Node tooling tests.
Shell regressions and PostgreSQL suites stay separate; none need deployment
credentials.

Regression fixtures must isolate the rule a test names: clear independent upload limits
when modeling a monthly rollover, use a fresh service cache per cold observation, and
distinguish policy rejection from unrelated auth or server failures. Tests of signed
capability expiry must not let it outlive the persisted write hold.

## Manual lanes

[`extended.yml`](../.github/workflows/extended.yml) exposes manually selected lanes.
The `lint-guardrails` lane isolates lint diagnostics, focused regressions, and
pinned managed-skill verification from runtime acceptance. `composer-guardrails` runs the full application gate followed
by composer save and recovery acceptance. All lanes run on GitHub-hosted machines without deployment
secrets. A passing `ci-gate` does not imply a manual lane ran.

Lanes use the real API, storage, processor, transport, and consumer with controlled
external Provider responses; they do not certify live credentials, platform audit, or
public posting. Playwright retries a failed test twice under `CI` unless the lane
command overrides it, so treat a retried pass as flaky rather than clean; traces and
screenshots are retained in the lane artifact before the next journey.

`managed-release` runs the full application, infrastructure, release, staging, and
documentation checks. It smokes credentials-free preflight and reviewed frontend
bundles for staging and production, plus role gates, migrations, and installed RLS
on fresh PostgreSQL. It validates the [managed runbook](../infra/cloudflare/README.md#release-and-rollback),
not live Cloudflare/Neon resources, email delivery, or external Provider approval.

Wrangler fires no cron triggers locally, so the acceptance API exposes a fixture-only
route that invokes the Automation Worker's scheduled dispatcher through its existing
service binding; stored due times are unchanged and no future clock is injected.

`versioned-contract` runs the full application gate plus contract artifact and
production-entry HTTP health smoke. The
[contract release workflow](../.github/workflows/contract-release.yml) prepares
branch preview artifacts without publishing; protected `contract-v*` tag pushes
on default-branch history alone can publish. See the
[release procedure](../packages/contracts/README.md#prepare-and-publish).

Live deployments follow the
[operator-run release path](../infra/cloudflare/README.md#release-and-rollback).

## Self-hosted release images

[`ci.yml`](../.github/workflows/ci.yml) and [`selfhost.yml`](../.github/workflows/selfhost.yml)
share [`selfhost-ci.yml`](../.github/workflows/selfhost-ci.yml), which builds the
app-only workerd runtime, migration image, and native media processor in parallel on
native amd64 and arm64 runners. Two downstream jobs smoke the exact artifacts without
rebuilding: email verification, authenticated database access, signed storage, queue
delivery, media processing, abrupt-restart recovery, and HTTPS.

Ordinary CI has read-only permissions and no registry login. Only published releases
and explicitly requested manual runs publish to GHCR, after image checks and
`cloudflare:check` pass. Lockfile and image vulnerability scans only report in
ordinary CI; high or critical findings block publication. See [self-hosting](self-hosting.md#published-images-and-ci).

## Caching

Cache only what restores faster than it rebuilds. Bun downloads, installed
`node_modules`, browser binaries, and the runtime and database image layers are not
cached. Installation always uses `--frozen-lockfile`; frontend-only installation
passes `selfhost: "false"` to skip the self-hosted runtime's npm install.

The processor image keeps a layer cache per architecture. The backend lane persists
Vite's content-addressed task store for type-check and build only — tests, integration
tests, secret scans, and repository checks run every time. No PostgreSQL state or
credentials are cached. Do not enable Vitest's filesystem module cache with the pinned Cloudflare test plugin: the
Worker runtime tries to read host-only cache paths.

## Quality tools

[`install-quality-tool.sh`](../scripts/ci/install-quality-tool.sh) installs pinned,
SHA-256-verified secret, spelling, vulnerability-scan, SBOM, and signing tools.

Spelling checks cover generated third-party notice bundles and localization tests.
File-scoped dictionaries preserve an upstream author's surname and the German month
names asserted by their owning tests. Real-checker controls ensure that other files,
other month names, and ordinary misspellings remain checked. Preserve attribution and
localization semantics rather than replacing them with English spellings.

The secret scanner keeps a live synthetic detection canary and reports redacted
finding details. Proven documentation and test false positives are matched by exact
value, source path, and detector rule, not file or commit exemptions. Real-scanner
controls verify that the processor fixture exception rejects different values,
paths, and prefixed values; different credentials in the same files still fail.

## Runner costs and branch protection

Standard GitHub-hosted runners are
[free for public repositories](https://docs.github.com/en/billing/concepts/product-billing/github-actions);
larger runners and artifact/cache storage are not. These workflows use standard
runners, and extended lanes keep diagnostic artifacts for seven days.

Require `ci-gate` in branch protection. Do not require conditional lane statuses:
deliberately unselected jobs skip. Only a completed hosted run proves the gate passed.
