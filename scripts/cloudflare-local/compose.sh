#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

exec docker compose --project-directory "$repo_root" \
  -f "$repo_root/scripts/cloudflare-local/compose.yml" "$@"
