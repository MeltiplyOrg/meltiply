#!/usr/bin/env bash
set -uo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

errors=0
degraded=0

ok() { printf '[ok] %s\n' "$1"; }
note() { printf '[note] %s\n' "$1"; }
fail() {
  printf '[error] %s\n' "$1" >&2
  errors=$((errors + 1))
}
warn() {
  printf '[warn] %s\n' "$1"
  degraded=$((degraded + 1))
}
hint() { printf '       %s\n' "$1" >&2; }

record() {
  local severity=$1 label=$2
  shift 2
  if "$@" >/dev/null 2>&1; then
    ok "$label"
  else
    case "$severity" in
      warn) warn "$label" ;;
      *) fail "$label" ;;
    esac
  fi
}

section() { printf '\n== %s ==\n' "$1"; }

# shellcheck source=local-env.sh
source "$repo_root/scripts/cloudflare-local/local-env.sh"
load_local_env "$repo_root/.env"

# The media processor runs in a linux/amd64 Cloudflare Container; `alchemy dev`
# builds and starts that image with the local Docker daemon, so a host without
# amd64 execution can boot the stack but never process media.
# shellcheck source=container-runtime.sh
source "$repo_root/scripts/cloudflare-local/container-runtime.sh"

api_port="${MELTIPLY_API_PORT:-8787}"
frontend_port="${MELTIPLY_FRONTEND_PORT:-3000}"
postgres_port="${MELTIPLY_CLOUDFLARE_POSTGRES_PORT:-5433}"
compose=("$repo_root/scripts/cloudflare-local/compose.sh")
dev_host="$(node "$repo_root/scripts/cloudflare-local/development-host.mjs")"
api_origin="http://${dev_host}:${api_port}"
frontend_origin="${APP_URL:-http://${dev_host}:${frontend_port}}"

http_code() {
  local url=$1
  shift
  curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' \
    "$@" "$url" 2>/dev/null || printf '000'
}

port_listener_pids() {
  ss -ltnpH 2>/dev/null | awk -v port=":$1 " 'index($0, port)' |
    grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u
}

section 'Toolchain'

check_node_version() {
  [[ "$(node --version)" == "v24.18.0" ]]
}
check_bun_version() {
  [[ "$(bun --version)" == "1.4.2" ]]
}
expected_alchemy_version() {
  node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).devDependencies.alchemy)' \
    "$repo_root/package.json"
}

check_alchemy_version() {
  [[ "$(bun run --no-install alchemy --version | tail -n 1 | tr -d '[:space:]')" == "alchemyv$expected_alchemy_version" ]]
}
check_opentofu_version() {
  .bin/tofu version -json |
    grep -Eq '"terraform_version"[[:space:]]*:[[:space:]]*"1\.12\.0"'
}

expected_alchemy_version="$(expected_alchemy_version)"
record fail "Node v24.18.0" check_node_version
record fail "Bun 1.4.2" check_bun_version
record fail "Alchemy $expected_alchemy_version" check_alchemy_version
record fail "OpenTofu 1.12.0" check_opentofu_version
record fail "Docker daemon reachable" docker info
record fail "Docker Compose available" docker compose version

if [[ "${ALCHEMY_LOCAL_CONTAINER_PLATFORM:-}" == "host" ]]; then
  note "the media processor builds natively for $(uname -m) (ALCHEMY_LOCAL_CONTAINER_PLATFORM=host)"
elif container_emulation_ready; then
  ok "local container runtime can execute $(container_image_platform)"
else
  note "no $(container_image_platform) execution on this $(uname -m) host; the media processor cannot run locally"
  hint "$(container_emulation_hint)"
fi

# runc applies Docker's CPU/memory flags only inside a cgroup v2 domain.
if container_cgroup_limits_ready; then
  ok "local container runtime can enforce processor CPU/memory limits"
else
  note "$(container_daemon_cgroup)/cgroup.type is threaded; the processor smoke cannot enforce its CPU/memory envelope"
  hint "$(container_cgroup_hint)"
fi

if command -v cloudflared >/dev/null 2>&1; then
  if "$repo_root/scripts/cloudflare-local/dev-tunnel.sh" named-possible; then
    ok "cloudflared available; a named tunnel on your domain is also possible"
    note "\`make dev\` uses a Quick Tunnel that Cloudflare deletes automatically"
    hint "MELTIPLY_DEV_TUNNEL_MODE=named gives a stable hostname but needs manual cleanup"
  else
    ok "cloudflared available for \`make dev\` quick tunnels"
    note "\`make dev\` will publish a Quick Tunnel that Cloudflare deletes automatically"
    hint "run \`cloudflared tunnel login\` only if you want a stable named hostname"
  fi
else
  note "cloudflared not installed; \`make dev\` will serve local origins only"
  hint "run scripts/cloudflare-local/dev-tunnel.sh binary for install options, or set MELTIPLY_DEV_TUNNEL=0"
fi

if command -v curl >/dev/null 2>&1 && command -v ss >/dev/null 2>&1; then
  ok "curl and ss available for live probes"
else
  warn "curl or ss missing; live-stack probes will be inconclusive"
fi

section 'Repository'

[[ -d node_modules ]] &&
  ok "workspace dependencies installed" ||
  fail "node_modules missing; run \`make setup\` or \`bun install\`"

check_root_local_vars() {
  local file=$1
  test -f "$file" || return 1
  grep -q '^BETTER_AUTH_SECRET=' "$file" || return 1
  grep -q '^APP_URL=' "$file" || return 1
  grep -q '^MAIL_FROM_ADDRESS=' "$file" || return 1
  grep -q '^TOKEN_ENCRYPTION_KEY=' "$file"
}
record fail "root .env has Better Auth/mail/encryption configuration" check_root_local_vars "$repo_root/.env"

warn_renamed_env() {
  local old=$1 replacement=$2
  [[ -z "${!old:-}" ]] || warn "$old is no longer read; use $replacement and delete $old from .env"
}
warn_renamed_env WRANGLER_DEV_PORT MELTIPLY_API_PORT
warn_renamed_env WRANGLER_DEV_IP MELTIPLY_API_HOST
warn_renamed_env WRANGLER_DEV_ENABLE_CONTAINERS MELTIPLY_DEV_CONTAINERS
warn_renamed_env WRANGLER_DEV_APP_URL APP_URL
warn_renamed_env WRANGLER_DEV_ALLOWED_ORIGINS ALLOWED_ORIGINS
warn_renamed_env CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB_AUTHENTICATED MELTIPLY_DEV_AUTHENTICATED_DATABASE_URL
warn_renamed_env CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DB_SYSTEM MELTIPLY_DEV_SYSTEM_DATABASE_URL

check_compose_services() {
  local services expected i
  mapfile -t services < <(
    "${compose[@]}" config --services 2>/dev/null | sort
  )
  [[ ${#services[@]} -eq 1 && "${services[0]}" == postgres ]] || return 1
  mapfile -t services < <(
    "${compose[@]}" --profile observability config --services 2>/dev/null | sort
  )
  expected=(grafana loki postgres prometheus pushgateway tempo)
  [[ ${#services[@]} -eq ${#expected[@]} ]] || return 1
  for i in "${!expected[@]}"; do
    [[ "${services[$i]}" == "${expected[$i]}" ]] || return 1
  done
}
record fail "compose defaults to postgres with optional observability profile" check_compose_services

section 'Live stack'

pg_running=0
if "${compose[@]}" ps --status running postgres 2>/dev/null | grep -q postgres; then
  pg_running=1
  if "${compose[@]}" exec -T postgres psql -U meltiply_rls -d meltiply -c 'SELECT 1' >/dev/null 2>&1; then
    ok "PostgreSQL target accepting queries on :${postgres_port}"
  else
    warn "PostgreSQL container running but not accepting queries"
    hint "run \`bun run db:start\` to (re)migrate and verify"
  fi
else
  note "PostgreSQL container stopped; run \`bun run db:start\`"
fi

probe_api() {
  local base=$1
  local health readiness
  health=$(http_code "${base}/api/v1/health")
  if [[ "$health" != '200' ]]; then
    return 1
  fi
  ok "API Worker healthy at ${base}/api/v1/health"
  readiness=$(http_code "${base}/api/v1/ready")
  if [[ "$readiness" == '200' ]]; then
    ok "API Worker ready at ${base}/api/v1/ready (database reachable)"
  else
    warn "API Worker answers but readiness reports ${readiness} at ${base}/api/v1/ready"
    hint "the Worker is up but its dependencies are not; check PostgreSQL above"
  fi
  return 0
}

api_ok=0
for api_base in "http://127.0.0.1:${api_port}" "$api_origin"; do
  if probe_api "$api_base"; then
    api_ok=1
    break
  fi
done

if ((api_ok == 0)); then
  warn "API Worker not responding on :${api_port} (${api_origin})"
fi

frontend_status=$(http_code "http://127.0.0.1:${frontend_port}/")
if [[ "$frontend_status" == '200' ]]; then
  ok "Frontend dev server serving on :${frontend_port}"

  baked_base_url="$(
    curl --silent --max-time 5 "http://127.0.0.1:${frontend_port}/src/main.tsx" 2>/dev/null |
      grep -o '"APP_URL"[^,}]*' | head -1 |
      sed 's/.*: *"\(.*\)"/\1/'
  )"
  # Alchemy never bakes a loopback origin; the app then calls the page's own origin.
  if [[ -z "$baked_base_url" && "$frontend_origin" =~ ^https?://(127\.0\.0\.1|localhost)(:|$) ]]; then
    ok "Browser calls the API through the page's own origin"
  elif [[ -z "$baked_base_url" ]]; then
    warn "browser did not bake APP_URL=${frontend_origin}"
    hint "restart \`make dev\` after changing APP_URL/.env so Vite re-injects it"
  elif [[ "$baked_base_url" != "$frontend_origin" ]]; then
    warn "browser bakes APP_URL=${baked_base_url}, doctor derived ${frontend_origin}"
    hint "restart \`make dev\` after changing APP_URL/.env so Vite re-injects it"
  else
    ok "Browser-baked app origin matches the derived origin (${frontend_origin})"
  fi
elif [[ "$frontend_status" != '000' ]]; then
  warn "Frontend dev server answered HTTP ${frontend_status} on :${frontend_port}"
else
  note "Frontend dev server not running on :${frontend_port}; run \`make dev\` or \`make frontend-boot\`"
fi

if [[ "$frontend_status" == '200' && "$api_ok" == '0' ]]; then
  warn "frontend is serving but no API Worker is reachable: views will show"
  warn "'Meltiply could not refresh this view / could not reach the API'"
  hint "start it with \`bun run dev:backend\` (backend only) or restart \`make dev\`"
fi

section 'Diagnostics'

orphan_runtime=''
if pgrep -f "$repo_root/.*workerd" >/dev/null 2>&1; then
  while IFS= read -r pid; do
    ancestor_is_supervisor=0
    walk_pid="$pid"
    for _ in 1 2 3 4 5 6; do
      walk_pid="$(ps -o ppid= -p "$walk_pid" 2>/dev/null | tr -d ' ')" || break
      [[ -n "$walk_pid" && "$walk_pid" != '1' ]] || break
      walk_cmd="$(ps -o args= -p "$walk_pid" 2>/dev/null || true)"
      if [[ "$walk_cmd" == *alchemy* || "$walk_cmd" == *vite* ]]; then
        ancestor_is_supervisor=1
        break
      fi
    done
    if ((ancestor_is_supervisor == 0)); then
      orphan_runtime="${orphan_runtime}${pid} "
    fi
  done < <(pgrep -f "$repo_root/.*workerd" 2>/dev/null)
fi
if [[ -n "$orphan_runtime" ]]; then
  warn "orphaned workerd runtime(s) without a live alchemy/vite parent: $(printf '%s' "$orphan_runtime" | sed 's/ *$//')"
  hint "free them with \`bun run local:teardown\`"
else
  ok "no orphaned workerd runtimes for this checkout"
fi

if ((api_ok == 0)); then
  port_pids="$(port_listener_pids "$api_port")"
  if [[ -n "$port_pids" ]]; then
    warn "port ${api_port} is held by pid(s) ${port_pids// /, } but the API is unhealthy"
    hint "inspect with: ps -fp ${port_pids// /,}"
  fi
fi

if [[ -d "$repo_root/.alchemy/local" ]]; then
  ok "local Cloudflare state present (.alchemy/local)"
else
  note "no local Cloudflare state yet; first \`bun run dev:backend\` will create it"
fi

section 'Summary'
if ((errors > 0)); then
  printf 'doctor found %d error(s), %d warning(s).\n' "$errors" "$degraded" >&2
  exit 1
fi
if ((degraded > 0)); then
  printf 'prerequisites are fine, but %d live-stack problem(s) need attention.\n' "$degraded" >&2
  exit 2
fi
printf 'Cloudflare-target environment is fully healthy.\n'
