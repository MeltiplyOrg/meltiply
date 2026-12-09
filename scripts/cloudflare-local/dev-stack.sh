#!/usr/bin/env bash
# Runs `alchemy dev` for the local stack:
#   full        API, automation, and state Workers plus the app and public site
#   backend     the three backend Workers only
#   acceptance  the backend with controlled Provider entrypoints
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# shellcheck source=local-env.sh
source "$repo_root/scripts/cloudflare-local/local-env.sh"
# shellcheck source=container-runtime.sh
source "$repo_root/scripts/cloudflare-local/container-runtime.sh"

scope="${1:-full}"
case "$scope" in
  full | backend | acceptance) ;;
  *)
    printf 'usage: dev-stack.sh [full|backend|acceptance]\n' >&2
    exit 2
    ;;
esac

cd "$repo_root"
load_local_env "$repo_root/.env"
configure_local_network "$repo_root"

export MELTIPLY_DEV_ACCEPTANCE=false
export MELTIPLY_DEV_CONTAINERS="${MELTIPLY_DEV_CONTAINERS:-true}"
if [[ "$scope" == "acceptance" ]]; then
  export MELTIPLY_DEV_ACCEPTANCE=true
  if [[ "$MELTIPLY_DEV_CONTAINERS" != "true" ]]; then
    printf 'Acceptance publication runs need MELTIPLY_DEV_CONTAINERS=true.\n' >&2
    exit 1
  fi
fi
case "$MELTIPLY_DEV_CONTAINERS" in
  true)
    if ! require_container_runtime 'the local media processor'; then
      printf 'Set MELTIPLY_DEV_CONTAINERS=false to boot without processing.\n' >&2
      exit 1
    fi
    ;;
  false) ;;
  *)
    printf 'MELTIPLY_DEV_CONTAINERS must be true or false, got: %s\n' \
      "$MELTIPLY_DEV_CONTAINERS" >&2
    exit 1
    ;;
esac

"$repo_root/scripts/cloudflare-local/database.sh" start
postgres_endpoint="$(node "$repo_root/scripts/cloudflare-local/postgres-endpoint.mjs")"
export MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL="${MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL:-postgres://meltiply_rls:meltiply-authenticated-local@${postgres_endpoint}/meltiply?sslmode=disable}"
export MELTIPLY_DEV_SYSTEM_DATABASE_URL="${MELTIPLY_DEV_SYSTEM_DATABASE_URL:-postgres://meltiply_system:meltiply-system-local@${postgres_endpoint}/meltiply?sslmode=disable}"
export MELTIPLY_AUTHENTICATED_DATABASE_URL="$MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL"
export MELTIPLY_SYSTEM_DATABASE_URL="$MELTIPLY_DEV_SYSTEM_DATABASE_URL"

# Local development never holds cloud credentials, so no run can change a live
# Cloudflare account.
unset CLOUDFLARE_API_KEY CLOUDFLARE_EMAIL ALCHEMY_PROFILE
export CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000000
export CLOUDFLARE_API_TOKEN=local-development-has-no-cloud-credentials
export ALCHEMY_TELEMETRY_DISABLED=1
# Astro self-daemonizes in agentic shells unless this is set.
export ASTRO_DEV_BACKGROUND=1

stage_owner="$(id -un | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9' | cut -c1-30)"
arguments=(dev --stage "dev_${stage_owner:-local}" --env-file /dev/null --no-input)
if [[ "$scope" != "full" ]]; then
  arguments+=(--exclude FrontendApp --exclude PublicSite)
fi
printf 'Local backend using http://%s:%s\n' "$MELTIPLY_API_HOST" "$MELTIPLY_API_PORT"
exec "$repo_root/node_modules/.bin/alchemy" "${arguments[@]}" alchemy.dev.run.ts
