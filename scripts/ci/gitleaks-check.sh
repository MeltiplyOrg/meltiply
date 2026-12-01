#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$repo_root"

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--all-history" ]; }; then
  echo "Usage: gitleaks-check.sh [--all-history]" >&2
  exit 2
fi

canary_prefix='xoxb-'
canary_marker='123456789012-'
canary_body='123456789012-abcdefghijklmnopqrstuvwx'
if printf 'token=%s%s%s\n' "$canary_prefix" "$canary_marker" "$canary_body" \
  | gitleaks detect --pipe --config scripts/ci/gitleaks.toml --no-banner --redact \
    >/dev/null 2>&1; then
  echo "gitleaks canary was not detected" >&2
  exit 1
fi

scan_args=(detect --config scripts/ci/gitleaks.toml --redact --verbose)
range="--all"
echo "secret scan: $range"
scan_args+=(--log-opts="$range")
gitleaks "${scan_args[@]}"
