#!/usr/bin/env bash

# Loads the root env file without replacing variables the caller already set.
load_local_env() {
  local env_file=$1
  local name assignment
  local -a inherited=()
  [[ -f "$env_file" ]] || return 0

  while IFS= read -r name; do
    [[ -z "${!name:-}" ]] || inherited+=("$name=${!name}")
  done < <(compgen -e)

  set -a
  # shellcheck disable=SC1090
  source "$env_file"
  set +a

  for assignment in "${inherited[@]}"; do
    export "$assignment"
  done
}

# Exports the ports, listener hosts, and browser origins every launcher shares.
configure_local_network() {
  local repo_root=$1
  local bind_host="127.0.0.1"
  local_dev_host="$(node "$repo_root/scripts/cloudflare-local/development-host.mjs")"
  [[ "$local_dev_host" == "127.0.0.1" || "$local_dev_host" == "localhost" ]] || bind_host="0.0.0.0"

  export MELTIPLY_API_PORT="${MELTIPLY_API_PORT:-8787}"
  export MELTIPLY_FRONTEND_PORT="${MELTIPLY_FRONTEND_PORT:-3000}"
  export PUBLIC_SITE_DEV_PORT="${PUBLIC_SITE_DEV_PORT:-4321}"
  export MELTIPLY_API_HOST="${MELTIPLY_API_HOST:-$bind_host}"
  export FRONTEND_DEV_HOST="${FRONTEND_DEV_HOST:-$bind_host}"
  export APP_URL="${APP_URL:-http://$local_dev_host:$MELTIPLY_FRONTEND_PORT}"
  export ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-$APP_URL}"
  export PUBLIC_SITE_URL="${PUBLIC_SITE_URL:-http://$local_dev_host:$PUBLIC_SITE_DEV_PORT}"
}
