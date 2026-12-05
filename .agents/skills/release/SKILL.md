---
name: release
description: Release Meltiply end-to-end across preflight, verification, publication, and post-release checks. Use for self-hosted container releases (v* GitHub Releases or GHCR tags), versioned OpenAPI contract releases (contract-v*), or managed Cloudflare and Neon releases.
---

# Release

Run an end-to-end release cleanly without skipping gates, colliding on tags, or leaving published artifacts broken or private.

## 1. Classify target and confirm scope

1. Read [STATE.md](../../../docs/STATE.md) to check the active lifecycle state (`developing`, `stabilizing`, or `production`) and compatibility constraints.
2. Check existing releases, tags, and recent default-branch CI status:

   ```bash
   git fetch origin
   gh release list --limit 10
   git ls-remote --tags origin
   gh run list --workflow ci.yml --branch master --limit 5
   ```

3. Select the release branch from the target:
   - **Self-hosted (`v*` / GHCR images):** [selfhost.yml](../../../.github/workflows/selfhost.yml) + [docs/self-hosting.md](../../../docs/self-hosting.md#published-images-and-ci). Pre-`1.0.0` beta releases target self-hosted only as GitHub prereleases (`--prerelease`), which skips updating `:latest`.
   - **API contract (`contract-v*`):** [contract-release.yml](../../../.github/workflows/contract-release.yml) + [packages/contracts/README.md](../../../packages/contracts/README.md#prepare-and-publish).
   - **Managed Cloudflare & Neon:** operator-run phased CLI flow in [infra/cloudflare/README.md](../../../infra/cloudflare/README.md#release-and-rollback). Managed deployments run from a protected workstation rather than CI.
4. Before any external mutation (creating a tag, publishing a GitHub Release, dispatching GHCR image publication, or running `--apply` against Cloudflare/Neon), confirm with the user:
   - Target scope (`selfhost`, `contract`, or `managed`)
   - Exact tag/version and whether it is a prerelease or stable (`:latest`)
   - Exact default-branch commit SHA (or whether a preparation/version PR must merge first)

Done: release target, exact tag/version, prerelease flag, and target SHA are confirmed and free of tag collisions.

## 2. Run pre-release gates

Verify the target commit on the protected default branch has a passing `ci-gate`, then run the target-specific checks from a clean checkout:

- **Every public release:** verify licensing, SBOM, and documentation integrity per [docs/licensing.md](../../../docs/licensing.md) and [AGENTS.md](../../../AGENTS.md#completion-gate):

  ```bash
  bun run security:supply-chain
  bun run test:supply-chain
  bun run docs:links
  ```

  Run `bun run notices` if frontend dependencies changed. Before any `1.0.0` stable cut or switching `STATE.md` to `production`, review [docs/release-acceptance.md](../../../docs/release-acceptance.md).

- **Self-hosted branch:** verify image workflow inputs, Compose formatting, and local build readiness (`bun run cloudflare:check` and the `vp fmt --check` paths listed in [selfhost.yml](../../../.github/workflows/selfhost.yml)). When testing locally before tagging, build all three native images and verify `/api/v1/health` and `/api/v1/ready` via [compose.selfhost.yml](../../../compose.selfhost.yml).
- **Contract branch:** prepare and verify source-bound metadata on a PR branch (keep `master`/`main` protected via PR):

  ```bash
  bun run contract:release:prepare
  bun run contract:check
  bun run contract:release:artifacts
  bun run contract:release:verify
  bun run release:test
  ```

  If a prior `contract-v*` release exists, run `bun run contract:diff --base contract-v<previousVersion>` and record any required breaking-change review token before merging.

- **Managed branch:** verify IaC and release tooling (`bun run iac:check`, `bun run release:test`, `bun run release:preflight:offline`) and provision database roles and protected `/protected/meltiply/<env>` inputs per [infra/cloudflare/README.md](../../../infra/cloudflare/README.md#release-and-rollback).

Done: all target gates pass on the exact release commit, and any required preparation PR is merged to the default branch.

## 3. Execute the release

- **Self-hosted (`v*` GitHub Release):**
  Create the release targeting the verified commit SHA with concise notes listing the published GHCR image tags, scope notice (for prereleases), and pull/start instructions from [docs/self-hosting.md](../../../docs/self-hosting.md#published-images-and-ci):

  ```bash
  gh release create "<tag>" \
    --target "<full-sha>" \
    --prerelease \ # omit only for stable releases that should move :latest
    --title "<tag>" \
    --notes-file /tmp/release-notes.md
  ```

  Use `gh workflow run selfhost.yml -f publish=true -f tag=<tag>` only when explicitly publishing GHCR tags without a GitHub Release.

- **API contract (`contract-v*`):**
  Verify `packages/contracts/release.json` and `CHANGELOG.md` are already merged on the default branch, then push the protected `contract-v<info.version>` tag on that exact merge commit so [contract-release.yml](../../../.github/workflows/contract-release.yml) publishes the immutable 4-asset release.

- **Managed Cloudflare & Neon:**
  Run the phased operator sequence from [infra/cloudflare/README.md](../../../infra/cloudflare/README.md#release-and-rollback) with isolated state and fresh `.release/<env>-<sha12>` directories:
  `preflight` → `hyperdrive:bootstrap` (bootstrap) → plan/approve/apply `foundation` (or `pause`) + `release:render` → `restore-point` → `migrate` → `cron --phase cron-pause` → Worker initialize/upload + `secrets` (stdin) + activate → `paused-consumers` (bootstrap) → `domain` plan/approve/apply → `release:smoke --phase version` / `live` (and staged `api-rollout` `5/25/50/100` for updates) → `unpause` plan/approve/apply → `cron --phase cron-activate` → `release:manifest`.
  Stop immediately on any failed rollout or smoke stage; keep Queue delivery and Cron paused until live smoke and operator checks pass.

Done: release publication or phased rollout completes without error.

## 4. Verify published artifacts

Never mark a release complete until the published output itself is verified:

- **Self-hosted:**
  1. Watch [selfhost.yml](../../../.github/workflows/selfhost.yml) to completion (`gh run watch <run-id> --exit-status`) and confirm `images` (`amd64` and `arm64` builds + Compose smoke), `cloudflare`, `publish`, and `manifests` all finish with `success`.
  2. Verify unauthenticated public pulls for every published image:

     ```bash
     for component in runtime database processor; do
       docker manifest inspect "ghcr.io/meltiplyorg/meltiply-$component:<tag>" >/dev/null
     done
     ```

     If `docker manifest inspect` fails with `unauthorized`, GHCR created a new package as private (`GITHUB_TOKEN` cannot change package visibility). Direct an org admin to switch each package's visibility to **Public** under `https://github.com/orgs/MeltiplyOrg/packages/container/package/meltiply-{runtime,database,processor}/settings`, then re-run `docker manifest inspect` until all three pass.
  3. Confirm `:latest` moved only for non-prerelease releases.

- **API contract:**
  Confirm [contract-release.yml](../../../.github/workflows/contract-release.yml) `validate` and `publish` succeeded, then download `openapi.json`, `openapi.yaml`, `changelog.json`, and `SHA256SUMS` from the release and verify `sha256sum --check SHA256SUMS`.

- **Managed Cloudflare & Neon:**
  Verify `release-manifest.json` passes validation against the active `unpause` outputs, and retain only the redacted manifest/evidence allowlist outside version control.

Done: downstream CI jobs succeeded, every published artifact or endpoint is independently verified, and public pullability (for self-hosted) is confirmed.

## 5. Report release record

Summarize only directly observed outputs:

- Release tag/version and target commit SHA
- GitHub Release URL and workflow run URL(s)
- Verified artifacts (`ghcr.io` image tags/digests, contract release assets, or `release-manifest.json` path)
- Exact verification commands run and their observed outcomes
- Remaining external obligations or follow-ups (such as Provider app review, live acceptance items in [docs/release-acceptance.md](../../../docs/release-acceptance.md), or GHCR visibility if newly created)
