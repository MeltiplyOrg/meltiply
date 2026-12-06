#!/usr/bin/env bash
set -euo pipefail

skip_dependencies=false
skip_image_pull=false

while (($# > 0)); do
  case "$1" in
    --skip-dependencies)
      skip_dependencies=true
      ;;
    --skip-image-pull)
      skip_image_pull=true
      ;;
    --)
      ;;
    *)
      printf 'unknown option: %s\n' "$1" >&2
      printf 'usage: %s [--skip-dependencies] [--skip-image-pull]\n' "$0" >&2
      exit 2
      ;;
  esac
  shift
done

enable_git_hooks() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  local configured existing
  configured=$(git config core.hooksPath || true)
  if [[ "$configured" == scripts/githooks ]]; then
    return 0
  fi
  existing=$(find "$(git rev-parse --git-path hooks)" -type f ! -name '*.sample' 2>/dev/null || true)
  if [[ -n "$configured" || -n "$existing" ]]; then
    echo "kept your Git hooks; call scripts/githooks/pre-push from your pre-push hook to run check:fast"
    return 0
  fi
  git config core.hooksPath scripts/githooks
}

copy_example() {
  local example=$1
  local target=${example%.example}
  if [[ ! -e "$target" ]]; then
    cp "$example" "$target"
    printf 'created %s from its non-secret example\n' "$target"
  fi
}

add_missing_example_keys() {
  local example=$1
  local target=${example%.example}
  while IFS= read -r line; do
    if [[ "$line" != *=* || "$line" == \#* ]]; then
      continue
    fi
    local key=${line%%=*}
    if ! grep -qE "^${key}=" "$target"; then
      printf '%s\n' "$line" >>"$target"
      printf 'added missing local placeholder %s to %s\n' "$key" "$target"
    fi
  done <"$example"
}

if [[ "$skip_dependencies" == false ]]; then
  if ! command -v bun >/dev/null 2>&1 || [[ "$(bun --version)" != "1.4.2" ]]; then
    echo "Bun 1.4.2 is required alongside Node.js 24.18.0." >&2
    echo "Install it with: curl -fsSL https://bun.sh/install | bash -s bun-v1.4.2" >&2
    exit 1
  fi

  bun install --frozen-lockfile
  npm ci --prefix scripts/selfhost --ignore-scripts
  enable_git_hooks
  ./scripts/infra/install-opentofu.sh
else
  echo "skipped dependency installation"
fi

copy_example .env.example
add_missing_example_keys .env.example
node ./scripts/cloudflare-local/complete-env.mjs .env

if [[ "$skip_image_pull" == false ]]; then
  ./scripts/cloudflare-local/compose.sh pull postgres
else
  echo "skipped explicit compose image pull"
fi
./scripts/cloudflare-local/database.sh seed

printf '\nCloudflare-target setup is ready. Run `bun run dev:backend`.\n'
printf 'Seed sign-in: alpha@meltiply.local / MeltiplyLocal1! (community workspace)\n'
