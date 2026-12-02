#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export PATH="$HOME/.local/bin:$PATH"

version=$(sed -n 's/.*tool=typos version=\([0-9.]*\).*/\1/p' scripts/ci/install-quality-tool.sh | head -n 1)
if [[ "$(typos --version 2>/dev/null)" != "typos-cli $version" ]]; then
  if [[ "$(uname -s)" != Linux ]]; then
    echo "skipped spelling: install typos $version to run it here; CI still checks" >&2
    exit 0
  fi
  ./scripts/ci/install-quality-tool.sh typos
fi
bash scripts/ci/typos-check.test.sh
typos --config scripts/ci/typos.toml
