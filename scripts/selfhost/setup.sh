#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../.." && pwd)"
env_file="${SELFHOST_ENV_FILE:-.env.selfhost}"
token_file="${SELFHOST_CF_TOKEN_FILE:-.env.cf}"
compose_file="${SELFHOST_COMPOSE_FILE:-compose.selfhost.yml}"
default_compose_url="https://raw.githubusercontent.com/meltiplyorg/meltiply/master/compose.selfhost.yml"
build_mode="auto"
skip_docker=false
skip_providers=false

usage() {
  printf 'usage: %s [--env-file <path>] [--token-file <path>] [--compose-file <path>] [--build | --no-build] [--skip-docker] [--skip-providers]\n' "$0"
}

while (($# > 0)); do
  case "$1" in
    --env-file)
      env_file=${2:?missing value for --env-file}
      shift 2
      ;;
    --token-file)
      token_file=${2:?missing value for --token-file}
      shift 2
      ;;
    --compose-file)
      compose_file=${2:?missing value for --compose-file}
      shift 2
      ;;
    --build)
      build_mode="build"
      shift
      ;;
    --no-build)
      build_mode="pull"
      shift
      ;;
    --skip-docker)
      skip_docker=true
      shift
      ;;
    --skip-providers)
      skip_providers=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'unknown option: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

prompt_yes_no() {
  local prompt=$1
  local fallback=${2:-y}
  local suffix reply
  if [[ "$fallback" == "y" ]]; then
    suffix="[Y/n]"
  else
    suffix="[y/N]"
  fi
  while true; do
    printf '%s %s: ' "$prompt" "$suffix"
    if ! IFS= read -r reply; then
      printf '\nInput closed.\n' >&2
      exit 1
    fi
    reply=${reply%$'\r'}
    if [[ -z "$reply" ]]; then
      reply=$fallback
    fi
    case "${reply,,}" in
      y|yes) return 0 ;;
      n|no) return 1 ;;
      *) printf 'Please enter y or n.\n' ;;
    esac
  done
}

read_env_value() {
  local file=$1
  local target_key=$2
  local line key
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
    key=${line%%=*}
    if [[ "$key" == "$target_key" ]]; then
      printf '%s' "${line#*=}"
      return 0
    fi
  done <"$file"
}

mask_secret() {
  local value=${1:-}
  local len=${#value}
  if ((len == 0)); then
    printf '<unset>'
  elif ((len <= 4)); then
    printf '****'
  else
    printf '****%s' "${value: -4}"
  fi
}

print_section() {
  printf '\n====================================================================\n'
  printf '%s\n' "$1"
  printf '====================================================================\n'
}

require_tool() {
  local cmd=$1
  if ! command -v "$cmd" >/dev/null 2>&1; then
    printf 'Missing required tool: %s\n' "$cmd" >&2
    exit 1
  fi
}

print_section "Meltiply Self-Host Guided Setup"
printf 'Configures Docker Compose, random secrets, Cloudflare Tunnel/DNS/Access,\n'
printf 'brute-force & Zero Trust lockdown, SMTP, and social OAuth providers.\n'

require_tool node
node_major=$(node -p 'Number(process.versions.node.split(".")[0])')
if ((node_major < 22)); then
  printf 'Node.js 22+ is required (found %s).\n' "$(node -v)" >&2
  exit 1
fi

if [[ "$skip_docker" == false ]]; then
  require_tool docker
  if ! docker compose version >/dev/null 2>&1; then
    printf 'Docker Compose v2 (`docker compose`) is required.\n' >&2
    exit 1
  fi
fi

print_section "Step 1/5: Docker Compose File"
if [[ ! -f "$compose_file" ]]; then
  if prompt_yes_no "$compose_file not found. Download compose.selfhost.yml now?" "y"; then
    require_tool curl
    curl -fsSL "$default_compose_url" -o "$compose_file"
    printf 'Downloaded %s.\n' "$compose_file"
  else
    printf 'Cannot continue without %s.\n' "$compose_file" >&2
    exit 1
  fi
else
  printf 'Found %s (outbound-only Cloudflare Tunnel, zero exposed host ports).\n' "$compose_file"
fi

print_section "Step 2/5: Generate Cryptographic Environment Seeds"
if [[ ! -f "$env_file" ]]; then
  SELFHOST_ENV_FILE="$env_file" node "$script_dir/configure.mjs"
else
  printf 'Using existing %s (preserving generated DB, auth, and encryption secrets).\n' "$env_file"
  chmod 600 "$env_file"
fi

print_section "Step 3/5: Cloudflare Tunnel, DNS, Zero Trust Lockdown & Edge Hardening"
used_cloudflare_setup=false
has_token=false
if [[ -f "$token_file" ]] && [[ -n "$(read_env_value "$token_file" "CF_ACCESS_API_TOKEN")$(read_env_value "$token_file" "CLOUDFLARE_API_TOKEN")" ]]; then
  has_token=true
fi

cf_prompt="Configure Cloudflare Tunnel, DNS, and Zero Trust lockdown automatically via Cloudflare API token?"
if [[ "$has_token" == true ]]; then
  chmod 600 "$token_file"
  cf_prompt="Found Cloudflare API token in $token_file. Run automated Cloudflare setup now?"
fi

if prompt_yes_no "$cf_prompt" "y"; then
  if [[ "$has_token" == false ]]; then
    printf '\nOpen this pre-filled link in your browser to create a scoped Cloudflare API token:\n'
    printf '  %s\n' "$(node "$script_dir/cloudflare-setup.mjs" --token-url)"
    printf '(Or paste an existing broad setup token — we will narrow or remove it at the end.)\n\n'
    while true; do
      printf 'Paste Cloudflare API token (hidden): '
      if [[ -t 0 ]]; then
        stty -echo
        if ! IFS= read -r cf_token; then
          stty echo
          printf '\nInput closed.\n' >&2
          exit 1
        fi
        stty echo
        printf '\n'
      else
        if ! IFS= read -r cf_token; then
          printf '\nInput closed.\n' >&2
          exit 1
        fi
      fi
      cf_token=${cf_token%$'\r'}
      if [[ -n "$cf_token" ]]; then
        break
      fi
      printf 'Token cannot be empty.\n'
    done
    mkdir -p "$(dirname "$token_file")"
    (umask 077 && printf 'CLOUDFLARE_API_TOKEN=%s\n' "$cf_token" >"$token_file")
    unset cf_token
    printf 'Saved token to %s (mode 0600).\n' "$token_file"
  fi

  current_app_url=$(read_env_value "$env_file" "APP_URL")
  while true; do
    if [[ -n "$current_app_url" ]]; then
      printf 'Public domain URL (APP_URL) [current: %s]: ' "$current_app_url"
    else
      printf 'Public domain URL (e.g. https://app.example.com): '
    fi
    if ! IFS= read -r input_app_url; then
      printf '\nInput closed.\n' >&2
      exit 1
    fi
    input_app_url=${input_app_url%$'\r'}
    target_app_url=${input_app_url:-$current_app_url}
    if [[ "$target_app_url" =~ ^https://[^/]+$ ]]; then
      break
    fi
    printf 'Please enter a valid https:// origin without trailing slash (e.g. https://app.example.com).\n'
  done

  protect_emails=""
  if prompt_yes_no "Lock down dashboard access at Cloudflare Edge so only your email(s) can reach it?" "y"; then
    printf 'Allowed email address(es), comma-separated (e.g. you@example.com): '
    if ! IFS= read -r protect_emails; then
      printf '\nInput closed.\n' >&2
      exit 1
    fi
    protect_emails=${protect_emails%$'\r'}
  fi

  cf_args=(
    "--apply"
    "--harden-zone"
    "--env-file" "$env_file"
    "--token-file" "$token_file"
    "--app-url" "$target_app_url"
  )
  if [[ -n "$protect_emails" ]]; then
    cf_args+=("--protect-email" "$protect_emails")
  fi
  node "$script_dir/cloudflare-setup.mjs" "${cf_args[@]}"
  used_cloudflare_setup=true
fi

print_section "Step 4/5: Email / SMTP & Social Provider Credentials"
if [[ "$skip_providers" == true ]]; then
  printf 'Skipped provider walkthrough (--skip-providers).\n'
else
  wizard_args=("--env-file" "$env_file")
  if [[ "$used_cloudflare_setup" == true ]]; then
    wizard_args+=("--skip-tunnel")
  fi
  bash "$script_dir/wizard.sh" "${wizard_args[@]}"
fi

print_section "Step 5/5: Build, Start & Security Verification"
if [[ "$skip_docker" == true ]]; then
  printf 'Skipped Docker Compose startup (--skip-docker).\n'
else
  docker compose --env-file "$env_file" -f "$compose_file" config --quiet
  if [[ "$build_mode" == "build" ]] || { [[ "$build_mode" == "auto" && -f "$repo_root/scripts/selfhost/Dockerfile" ]] && prompt_yes_no "Build images from local source before starting?" "y"; }; then
    docker compose --env-file "$env_file" -f "$compose_file" build
    docker compose --env-file "$env_file" -f "$compose_file" up -d --no-build --wait
  else
    docker compose --env-file "$env_file" -f "$compose_file" up -d --wait
  fi
  printf '\nRunning containers (verify zero exposed host ports):\n'
  docker compose --env-file "$env_file" -f "$compose_file" ps
fi

app_url_final=$(read_env_value "$env_file" "APP_URL")
print_section "Security Checklist & Token Narrowing"
printf 'Built-in & edge protections active:\n'
printf '  1. Zero exposed host ports (outbound-only Cloudflare Tunnel).\n'
printf '  2. Hardened read-only containers with cap_drop=ALL and no-new-privileges.\n'
printf '  3. Built-in PostgreSQL auth rate limiting + one-time owner registration lock.\n'
if [[ -n "$app_url_final" ]]; then
  printf '  4. Claim Owner account once at: %s/sign-in\n' "$app_url_final"
  printf '     View your one-time AUTH_SETUP_SECRET securely with:\n'
  printf '       grep '\''^AUTH_SETUP_SECRET='\'' %s\n' "$env_file"
fi

if [[ -f "$token_file" ]]; then
  printf '\nCloudflare token hygiene:\n'
  printf '  %s contains a setup token (%s).\n' "$token_file" "$(mask_secret "$(read_env_value "$token_file" "CLOUDFLARE_API_TOKEN")$(read_env_value "$token_file" "CF_ACCESS_API_TOKEN")")"
  if prompt_yes_no "Remove $token_file from disk now (recommended)?" "y"; then
    rm -f "$token_file"
    printf '  -> Removed %s.\n' "$token_file"
  fi
  printf '  If your setup token had broad/full permissions, revoke it in Cloudflare Dashboard\n'
  printf '  and replace any long-lived automation token with the minimal scopes from:\n'
  printf '    node %s/cloudflare-setup.mjs --token-url\n' "$script_dir"
fi
