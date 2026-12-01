#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
env_file="${SELFHOST_ENV_FILE:-.env.selfhost}"
skip_tunnel=false

usage() {
  printf 'usage: %s [--env-file <path>] [--skip-tunnel]\n' "$0"
}

while (($# > 0)); do
  case "$1" in
    --env-file)
      if (($# < 2)) || [[ -z "${2:-}" ]]; then
        printf 'missing value for --env-file\n' >&2
        usage >&2
        exit 2
      fi
      env_file=$2
      shift 2
      ;;
    --env-file=*)
      env_file=${1#--env-file=}
      if [[ -z "$env_file" ]]; then
        printf 'missing value for --env-file\n' >&2
        usage >&2
        exit 2
      fi
      shift
      ;;
    --skip-tunnel)
      skip_tunnel=true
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

declare -A env_map=()
declare -A touched_keys=()
ordered_touched_keys=()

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

get_env() {
  local key=$1
  printf '%s' "${env_map[$key]:-}"
}

set_env() {
  local key=$1
  local value=$2
  env_map["$key"]=$value
  if [[ -z "${touched_keys[$key]:-}" ]]; then
    touched_keys["$key"]=1
    ordered_touched_keys+=("$key")
  fi
}

load_env_file() {
  local file=$1
  local line key value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    if [[ -z "$line" || "$line" == \#* || "$line" != *=* ]]; then
      continue
    fi
    key=${line%%=*}
    value=${line#*=}
    env_map["$key"]=$value
  done <"$file"
}

_wizard_tmp_file=""
cleanup_tmp_file() {
  if [[ -n "$_wizard_tmp_file" && -e "$_wizard_tmp_file" ]]; then
    rm -f "$_wizard_tmp_file"
  fi
}
trap cleanup_tmp_file EXIT HUP INT TERM

write_env_file() {
  local file=$1
  local dir line key
  declare -A written_keys=()
  dir="$(dirname "$file")"
  mkdir -p "$dir"
  umask 077
  _wizard_tmp_file="$(mktemp "${file}.tmp.XXXXXX")"

  if [[ -f "$file" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line=${line%$'\r'}
      if [[ -n "$line" && "$line" != \#* && "$line" == *=* ]]; then
        key=${line%%=*}
        if [[ -n "${touched_keys[$key]:-}" ]]; then
          printf '%s=%s\n' "$key" "${env_map[$key]:-}" >>"$_wizard_tmp_file"
          written_keys["$key"]=1
          continue
        fi
      fi
      printf '%s\n' "$line" >>"$_wizard_tmp_file"
    done <"$file"
  fi

  for key in "${ordered_touched_keys[@]}"; do
    if [[ -z "${written_keys[$key]:-}" ]]; then
      printf '%s=%s\n' "$key" "${env_map[$key]:-}" >>"$_wizard_tmp_file"
      written_keys["$key"]=1
    fi
  done

  chmod 600 "$_wizard_tmp_file"
  mv "$_wizard_tmp_file" "$file"
  _wizard_tmp_file=""
  chmod 600 "$file"
}

read_line() {
  local __var_name=$1
  local value=""
  if ! IFS= read -r value; then
    printf '\nAborted.\n' >&2
    exit 1
  fi
  printf -v "$__var_name" '%s' "$value"
}

read_secret_line() {
  local __var_name=$1
  local value=""
  if ! IFS= read -r -s value; then
    printf '\nAborted.\n' >&2
    exit 1
  fi
  printf '\n'
  printf -v "$__var_name" '%s' "$value"
}

prompt_yes_no() {
  local prompt=$1
  local default_answer=${2:-n}
  local hint reply normalized
  if [[ "$default_answer" == "y" ]]; then
    hint="Y/n"
  else
    hint="y/N"
  fi
  while true; do
    printf '%s [%s]: ' "$prompt" "$hint"
    read_line reply
    normalized=$(printf '%s' "$reply" | tr '[:upper:]' '[:lower:]')
    if [[ -z "$normalized" ]]; then
      normalized=$default_answer
    fi
    case "$normalized" in
      y|yes) return 0 ;;
      n|no) return 1 ;;
      *) printf 'Please enter y or n.\n' ;;
    esac
  done
}

prompt_plain() {
  local key=$1
  local label=$2
  local fallback=${3:-}
  local validator=${4:-}
  local current display input candidate
  current=$(get_env "$key")
  if [[ -n "$current" ]]; then
    display=$current
  elif [[ -n "$fallback" ]]; then
    display=$fallback
  else
    display="<unset>"
  fi

  while true; do
    printf '  %s (%s) [current: %s]\n' "$label" "$key" "$display"
    if [[ -n "$current" || -n "$fallback" ]]; then
      printf '  Enter value (Enter=keep/default, '\''-'\''=clear): '
    else
      printf '  Enter value (Enter=skip): '
    fi
    read_line input
    if [[ -z "$input" ]]; then
      candidate=${current:-$fallback}
    elif [[ "$input" == "-" ]]; then
      candidate=""
    else
      candidate=$input
    fi
    if [[ -n "$validator" ]] && ! "$validator" "$candidate"; then
      continue
    fi
    set_env "$key" "$candidate"
    if [[ -n "$candidate" ]]; then
      printf '  -> Set %s=%s\n' "$key" "$candidate"
    else
      printf '  -> Cleared %s (<unset>)\n' "$key"
    fi
    break
  done
}

prompt_secret() {
  local key=$1
  local label=$2
  local required=${3:-false}
  local current input
  current=$(get_env "$key")
  while true; do
    printf '  %s (%s) [current: %s]\n' "$label" "$key" "$(mask_secret "$current")"
    if [[ -n "$current" && "$required" == true ]]; then
      printf '  Enter value (hidden, Enter=keep current): '
    elif [[ -n "$current" ]]; then
      printf '  Enter value (hidden, Enter=keep current, '\''-'\''=clear): '
    elif [[ "$required" == true ]]; then
      printf '  Enter value (hidden, required): '
    else
      printf '  Enter value (hidden, Enter=skip): '
    fi
    read_secret_line input
    if [[ -z "$input" ]]; then
      if [[ "$required" == true && -z "$current" ]]; then
        printf '  %s is required.\n' "$key"
        continue
      fi
      printf '  -> Kept %s=%s\n' "$key" "$(mask_secret "$current")"
      break
    elif [[ "$input" == "-" && "$required" != true ]]; then
      set_env "$key" ""
      printf '  -> Cleared %s (<unset>)\n' "$key"
      break
    elif [[ "$input" == "-" && "$required" == true ]]; then
      printf '  %s is required and cannot be cleared.\n' "$key"
    else
      set_env "$key" "$input"
      printf '  -> Saved %s=%s\n' "$key" "$(mask_secret "$input")"
      break
    fi
  done
}

prompt_bool_flag() {
  local key=$1
  local label=$2
  local fallback=${3:-n}
  local current default_answer
  current=$(get_env "$key")
  if [[ "$current" == "true" ]]; then
    default_answer="y"
  elif [[ "$current" == "false" ]]; then
    default_answer="n"
  else
    default_answer=$fallback
  fi
  if prompt_yes_no "  $label ($key)" "$default_answer"; then
    set_env "$key" "true"
    printf '  -> Set %s=true\n' "$key"
  else
    set_env "$key" "false"
    printf '  -> Set %s=false\n' "$key"
  fi
}

validate_http_origin() {
  local value=$1
  if [[ -z "$value" ]]; then
    printf '  APP_URL cannot be empty.\n'
    return 1
  fi
  if [[ ! "$value" =~ ^https?://[^/]+$ ]]; then
    printf '  Enter an origin without a trailing slash (for example https://app.example.com or http://localhost:3000).\n'
    return 1
  fi
  return 0
}

validate_https_s3_origin() {
  local value=$1
  if [[ -z "$value" ]]; then
    printf '  S3_ENDPOINT cannot be empty when S3 storage is enabled.\n'
    return 1
  fi
  if [[ ! "$value" =~ ^https://[^/]+$ ]]; then
    printf '  S3_ENDPOINT must be an https:// origin with no path or trailing slash.\n'
    return 1
  fi
  return 0
}

validate_non_empty() {
  local value=$1
  if [[ -z "$value" ]]; then
    printf '  Value cannot be empty.\n'
    return 1
  fi
  return 0
}

print_section() {
  printf '\n====================================================================\n'
  printf '%s\n' "$1"
  printf '====================================================================\n'
}

provider_has_values() {
  local key
  for key in "$@"; do
    if [[ -n "$(get_env "$key")" && "$(get_env "$key")" != "false" ]]; then
      return 0
    fi
  done
  return 1
}

configure_platform() {
  local step_title=$1
  local portal_lines=$2
  local callback_path=$3
  local scopes_note=$4
  local id_key=$5
  local id_label=$6
  local secret_key=$7
  local secret_label=$8
  local accepted_key=$9
  local extra_kind=${10:-}
  local extra_key=${11:-}
  local extra_label=${12:-}

  local app_url default_open="n"
  app_url=$(get_env "APP_URL")
  if [[ -z "$app_url" ]]; then
    app_url="http://localhost:3000"
  fi
  if provider_has_values "$id_key" "$secret_key" "$accepted_key"; then
    default_open="y"
  fi

  print_section "$step_title"
  printf '%s\n' "$portal_lines"
  printf 'Callback URL to register: %s%s\n' "$app_url" "$callback_path"
  printf 'Required scopes / notes:  %s\n' "$scopes_note"
  printf 'Current status: %s=%s | %s=%s | %s=%s\n' \
    "$id_key" "$(mask_secret "$(get_env "$id_key")")" \
    "$secret_key" "$(mask_secret "$(get_env "$secret_key")")" \
    "$accepted_key" "${env_map[$accepted_key]:-false}"

  if ! prompt_yes_no "Configure or edit this platform now?" "$default_open"; then
    return 0
  fi

  prompt_secret "$id_key" "$id_label"
  prompt_secret "$secret_key" "$secret_label"
  if [[ "$extra_kind" == "prefix" ]]; then
    prompt_plain "$extra_key" "$extra_label" "" ""
  fi
  prompt_bool_flag "$accepted_key" "Enable live acceptance flag after platform approval"
  if [[ "$extra_kind" == "engagement" ]]; then
    prompt_bool_flag "$extra_key" "$extra_label"
  fi
}

print_section "Meltiply Self-Host Credential Wizard"
printf 'Target env file: %s\n' "$env_file"
printf 'All credential inputs are hidden while typing and masked to the last 4 characters.\n'

if [[ ! -f "$env_file" ]]; then
  printf '\n%s does not exist yet.\n' "$env_file"
  if [[ -f "$script_dir/configure.mjs" ]] && command -v node >/dev/null 2>&1; then
    if prompt_yes_no "Generate core runtime secrets with configure.mjs first?" "y"; then
      SELFHOST_ENV_FILE="$env_file" node "$script_dir/configure.mjs"
    fi
  fi
fi

load_env_file "$env_file"

if [[ -n "$(get_env "AUTH_SETUP_SECRET")" || -n "$(get_env "BETTER_AUTH_SECRET")" ]]; then
  printf '\nExisting generated runtime secrets (preserved unchanged):\n'
  printf '  BETTER_AUTH_SECRET    : %s\n' "$(mask_secret "$(get_env "BETTER_AUTH_SECRET")")"
  printf '  AUTH_SETUP_SECRET     : %s\n' "$(mask_secret "$(get_env "AUTH_SETUP_SECRET")")"
  printf '  TOKEN_ENCRYPTION_KEY  : %s\n' "$(mask_secret "$(get_env "TOKEN_ENCRYPTION_KEY")")"
fi

if [[ "$skip_tunnel" == true && -n "$(get_env "APP_URL")" && -n "$(get_env "CLOUDFLARED_TUNNEL_TOKEN")" ]]; then
  print_section "Step 1/8: Public Base URL & Cloudflare Tunnel (Configured)"
  printf '  APP_URL                  : %s\n' "$(get_env "APP_URL")"
  printf '  CLOUDFLARED_TUNNEL_TOKEN : %s\n' "$(mask_secret "$(get_env "CLOUDFLARED_TUNNEL_TOKEN")")"
else
  print_section "Step 1/8: Public Base URL & Cloudflare Tunnel"
  printf 'No host ports are exposed; all traffic travels outbound-only through Cloudflare Tunnel.\n'
  printf 'Portal: https://one.dash.cloudflare.com/ (Networks -> Tunnels)\n'
  printf 'Point your public hostname to: http://runtime:8080 (or http://127.0.0.1:8080)\n'
  printf 'Guide: docs/self-hosting.md#https-and-public-callbacks\n'
  prompt_plain "APP_URL" "Public base URL (e.g. https://dev.meltiply.com)" "" validate_http_origin
  prompt_secret "CLOUDFLARED_TUNNEL_TOKEN" "Cloudflare Tunnel token" true
fi

print_section "Step 2/8: Email / SMTP (Optional)"
printf 'Enables email verification, password reset links, and member invitations.\n'
printf 'Leave empty to disable verification for local/private installs.\n'
printf 'Examples: Postmark, Mailgun, Amazon SES, Resend SMTP, or smtps://user:pass@host:465\n'
email_default="n"
if provider_has_values "MAIL_FROM_ADDRESS" "SELFHOST_SMTP_URL"; then
  email_default="y"
fi
if prompt_yes_no "Configure or edit email/SMTP now?" "$email_default"; then
  prompt_plain "MAIL_FROM_ADDRESS" "Sender email address" "" ""
  prompt_secret "SELFHOST_SMTP_URL" "SMTP URL (e.g. smtps://user:pass@mail.example.com:465)"
  if [[ -n "$(get_env "MAIL_FROM_ADDRESS")" && -n "$(get_env "SELFHOST_SMTP_URL")" ]]; then
    prompt_bool_flag "SELFHOST_REQUIRE_EMAIL_VERIFICATION" "Require email verification before sign-in" "y"
  fi
fi

configure_platform \
  "Step 3/8: Facebook Pages (Optional)" \
  "Portal: https://developers.facebook.com/apps/ (App with Facebook Login)" \
  "/api/v1/platforms/facebook/callback" \
  "pages_show_list, pages_read_engagement, pages_manage_posts (+ optional pages_manage_engagement, read_insights, pages_read_user_content, business_management; do NOT add publish_video)" \
  "FACEBOOK_CLIENT_ID" "Facebook App ID" \
  "FACEBOOK_CLIENT_SECRET" "Facebook App Secret" \
  "FACEBOOK_LIVE_ACCEPTED"

configure_platform \
  "Step 4/8: Instagram (Optional)" \
  "Portal: https://developers.facebook.com/apps/ (Instagram API with Instagram Login)" \
  "/api/v1/platforms/instagram/callback" \
  "instagram_business_basic, instagram_business_content_publish (+ optional instagram_business_manage_comments, instagram_business_manage_insights)" \
  "INSTAGRAM_CLIENT_ID" "Instagram App ID" \
  "INSTAGRAM_CLIENT_SECRET" "Instagram App Secret" \
  "INSTAGRAM_LIVE_ACCEPTED" \
  "engagement" "INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED" "Enable Instagram engagement/insights scopes"

configure_platform \
  "Step 5/8: Threads (Optional)" \
  "Portal: https://developers.facebook.com/apps/ (Threads API app)" \
  "/api/v1/platforms/threads/callback" \
  "threads_basic, threads_content_publish, threads_delete, threads_location_tagging, threads_share_to_instagram, threads_keyword_search, threads_manage_mentions (+ optional insights/replies)" \
  "THREADS_CLIENT_ID" "Threads App ID" \
  "THREADS_CLIENT_SECRET" "Threads App Secret" \
  "THREADS_LIVE_ACCEPTED" \
  "engagement" "THREADS_ENGAGEMENT_LIVE_ACCEPTED" "Enable Threads engagement/insights scopes"

app_url_now=$(get_env "APP_URL")
if [[ -z "$app_url_now" ]]; then
  app_url_now="http://localhost:3000"
fi
configure_platform \
  "Step 6/8: TikTok (Optional)" \
  $'Portal: https://developers.tiktok.com/ (Login Kit + Content Posting API)\nGuidelines: https://developers.tiktok.com/doc/content-sharing-guidelines\nVerify media URL prefix in portal: '"${app_url_now}"'/api/v1/provider-media/' \
  "/api/v1/platforms/tiktok/callback" \
  "user.info.basic (required), video.publish, video.upload, user.info.profile, user.info.stats, video.list (Direct Post requires TikTok audit)" \
  "TIKTOK_CLIENT_KEY" "TikTok Client Key" \
  "TIKTOK_CLIENT_SECRET" "TikTok Client Secret" \
  "TIKTOK_LIVE_ACCEPTED" \
  "prefix" "TIKTOK_MEDIA_URL_PREFIX" "Optional TikTok media URL prefix override"

configure_platform \
  "Step 7/8: YouTube (Optional)" \
  $'Console: https://console.cloud.google.com/\nEnable YouTube Data API v3 & Analytics API: https://console.cloud.google.com/apis/library\nOAuth consent screen: https://console.cloud.google.com/apis/consent\nOAuth Web Credentials: https://console.cloud.google.com/apis/credentials' \
  "/api/v1/platforms/youtube/callback" \
  "youtube.upload, youtube.readonly (required), yt-analytics.readonly, youtube.force-ssl" \
  "YOUTUBE_SHORTS_CLIENT_ID" "Google OAuth Client ID" \
  "YOUTUBE_SHORTS_CLIENT_SECRET" "Google OAuth Client Secret" \
  "YOUTUBE_LIVE_ACCEPTED"

print_section "Step 8/8: External S3 Object Storage (Optional)"
printf 'Local persistent R2 is used by default and needs no setup.\n'
printf 'Guide: docs/self-hosting.md#object-storage\n'
s3_default="n"
if [[ "$(get_env "OBJECT_STORAGE_PROVIDER")" == "s3" ]]; then
  s3_default="y"
fi
if prompt_yes_no "Use an external S3-compatible bucket instead of local R2?" "$s3_default"; then
  set_env "OBJECT_STORAGE_PROVIDER" "s3"
  prompt_plain "S3_ENDPOINT" "S3 HTTPS endpoint origin (no path)" "" validate_https_s3_origin
  prompt_plain "S3_BUCKET" "S3 bucket name" "" validate_non_empty
  prompt_plain "S3_REGION" "S3 region" "us-east-1" validate_non_empty
  prompt_bool_flag "S3_FORCE_PATH_STYLE" "Use path-style addressing (true for MinIO/Ceph, false for AWS)"
  prompt_secret "S3_ACCESS_KEY_ID" "S3 Access Key ID"
  prompt_secret "S3_SECRET_ACCESS_KEY" "S3 Secret Access Key"
else
  if [[ "$(get_env "OBJECT_STORAGE_PROVIDER")" == "s3" ]]; then
    set_env "OBJECT_STORAGE_PROVIDER" "r2"
    printf '  -> Switched OBJECT_STORAGE_PROVIDER back to r2\n'
  fi
fi

print_section "Summary (Secrets Masked to Last 4 Characters)"
printf 'Target file: %s\n' "$env_file"
printf '  APP_URL                    : %s\n' "${env_map[APP_URL]:-<unset>}"
printf '  CLOUDFLARED_TUNNEL_TOKEN   : %s\n' "$(mask_secret "$(get_env "CLOUDFLARED_TUNNEL_TOKEN")")"
printf '  MAIL_FROM_ADDRESS          : %s\n' "${env_map[MAIL_FROM_ADDRESS]:-<unset>}"
printf '  SELFHOST_SMTP_URL          : %s\n' "$(mask_secret "$(get_env "SELFHOST_SMTP_URL")")"
printf '  FACEBOOK                   : id=%s secret=%s live=%s\n' \
  "$(mask_secret "$(get_env "FACEBOOK_CLIENT_ID")")" \
  "$(mask_secret "$(get_env "FACEBOOK_CLIENT_SECRET")")" \
  "${env_map[FACEBOOK_LIVE_ACCEPTED]:-false}"
printf '  INSTAGRAM                  : id=%s secret=%s live=%s engagement=%s\n' \
  "$(mask_secret "$(get_env "INSTAGRAM_CLIENT_ID")")" \
  "$(mask_secret "$(get_env "INSTAGRAM_CLIENT_SECRET")")" \
  "${env_map[INSTAGRAM_LIVE_ACCEPTED]:-false}" \
  "${env_map[INSTAGRAM_ENGAGEMENT_LIVE_ACCEPTED]:-false}"
printf '  THREADS                    : id=%s secret=%s live=%s engagement=%s\n' \
  "$(mask_secret "$(get_env "THREADS_CLIENT_ID")")" \
  "$(mask_secret "$(get_env "THREADS_CLIENT_SECRET")")" \
  "${env_map[THREADS_LIVE_ACCEPTED]:-false}" \
  "${env_map[THREADS_ENGAGEMENT_LIVE_ACCEPTED]:-false}"
printf '  TIKTOK                     : key=%s secret=%s live=%s\n' \
  "$(mask_secret "$(get_env "TIKTOK_CLIENT_KEY")")" \
  "$(mask_secret "$(get_env "TIKTOK_CLIENT_SECRET")")" \
  "${env_map[TIKTOK_LIVE_ACCEPTED]:-false}"
printf '  YOUTUBE                    : id=%s secret=%s live=%s\n' \
  "$(mask_secret "$(get_env "YOUTUBE_SHORTS_CLIENT_ID")")" \
  "$(mask_secret "$(get_env "YOUTUBE_SHORTS_CLIENT_SECRET")")" \
  "${env_map[YOUTUBE_LIVE_ACCEPTED]:-false}"
printf '  OBJECT_STORAGE_PROVIDER    : %s\n' "${env_map[OBJECT_STORAGE_PROVIDER]:-r2}"
if [[ "$(get_env "OBJECT_STORAGE_PROVIDER")" == "s3" ]]; then
  printf '  S3                         : endpoint=%s bucket=%s key=%s secret=%s\n' \
    "${env_map[S3_ENDPOINT]:-<unset>}" \
    "${env_map[S3_BUCKET]:-<unset>}" \
    "$(mask_secret "$(get_env "S3_ACCESS_KEY_ID")")" \
    "$(mask_secret "$(get_env "S3_SECRET_ACCESS_KEY")")"
fi

printf '\n'
if ! prompt_yes_no "Save these settings to $env_file?" "y"; then
  printf 'No changes written.\n'
  exit 0
fi

write_env_file "$env_file"
printf '\nSaved %s (mode 0600).\n' "$env_file"
printf 'Apply changes (outbound-only via Cloudflare Tunnel, no exposed ports):\n'
printf '  docker compose --env-file %s -f compose.selfhost.yml up -d --wait\n' "$env_file"
