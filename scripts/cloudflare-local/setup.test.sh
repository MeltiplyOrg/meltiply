#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT HUP INT TERM

mkdir -p \
  "$fixture/bin" \
  "$fixture/scripts/infra" \
  "$fixture/scripts/cloudflare-local"

cat >"$fixture/bin/bun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "--version" ]]; then
  printf '1.4.2\n'
  exit 0
fi
printf 'bun %s\n' "$*" >>"$COMMAND_LOG"
EOF

cat >"$fixture/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >>"$COMMAND_LOG"
EOF

cat >"$fixture/bin/npm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'npm %s\n' "$*" >>"$COMMAND_LOG"
EOF

cat >"$fixture/scripts/infra/install-opentofu.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'install-opentofu\n' >>"$COMMAND_LOG"
EOF

cp "$repo_root/scripts/cloudflare-local/compose.sh" \
  "$fixture/scripts/cloudflare-local/compose.sh"
cp "$repo_root/scripts/cloudflare-local/complete-env.mjs" \
  "$fixture/scripts/cloudflare-local/complete-env.mjs"

cat >"$fixture/scripts/cloudflare-local/database.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'database %s\n' "$*" >>"$COMMAND_LOG"
EOF

chmod +x \
  "$fixture/bin/bun" \
  "$fixture/bin/docker" \
  "$fixture/bin/npm" \
  "$fixture/scripts/infra/install-opentofu.sh" \
  "$fixture/scripts/cloudflare-local/compose.sh" \
  "$fixture/scripts/cloudflare-local/database.sh"

cat >"$fixture/.env.example" <<'EOF'
APP_URL=http://localhost:8787
EOF

assert_logged() {
  local expected=$1
  if ! grep -Fxq "$expected" "$COMMAND_LOG"; then
    printf 'expected command was not run: %s\n' "$expected" >&2
    printf 'command log:\n' >&2
    cat "$COMMAND_LOG" >&2
    exit 1
  fi
}

assert_not_logged() {
  local unexpected=$1
  if grep -Fxq "$unexpected" "$COMMAND_LOG"; then
    printf 'unexpected command was run: %s\n' "$unexpected" >&2
    printf 'command log:\n' >&2
    cat "$COMMAND_LOG" >&2
    exit 1
  fi
}

export COMMAND_LOG="$fixture/commands.log"
export PATH="$fixture/bin:$PATH"

: >"$COMMAND_LOG"
git init --quiet "$fixture"
(
  cd "$fixture"
  "$repo_root/scripts/cloudflare-local/setup.sh"
)
assert_logged "bun install --frozen-lockfile"
assert_logged "npm ci --prefix scripts/selfhost --ignore-scripts"
[[ "$(git -C "$fixture" config core.hooksPath)" == "scripts/githooks" ]]
assert_logged "install-opentofu"
grep -Fq 'pull postgres' "$COMMAND_LOG" ||
  { echo "expected a postgres image pull" >&2; cat "$COMMAND_LOG" >&2; exit 1; }
assert_logged "database seed"

cp "$fixture/.env" "$fixture/first-setup.env"
: >"$COMMAND_LOG"
(
  cd "$fixture"
  "$repo_root/scripts/cloudflare-local/setup.sh" \
    --skip-dependencies \
    --skip-image-pull
)
assert_not_logged "bun install --frozen-lockfile"
assert_not_logged "npm ci --prefix scripts/selfhost --ignore-scripts"
assert_not_logged "install-opentofu"
[[ "$(git -C "$fixture" config core.hooksPath)" == "scripts/githooks" ]]
if grep -Fq 'pull postgres' "$COMMAND_LOG"; then
  echo "--skip-image-pull still pulled postgres" >&2
  cat "$COMMAND_LOG" >&2
  exit 1
fi
assert_logged "database seed"
cmp "$fixture/first-setup.env" "$fixture/.env"

git -C "$fixture" config --unset core.hooksPath
(
  cd "$fixture"
  "$repo_root/scripts/cloudflare-local/setup.sh" --skip-dependencies --skip-image-pull
)
if git -C "$fixture" config core.hooksPath; then
  echo "--skip-dependencies enabled a hook whose dependencies may be missing" >&2
  exit 1
fi

git -C "$fixture" config core.hooksPath custom-hooks
(
  cd "$fixture"
  "$repo_root/scripts/cloudflare-local/setup.sh" --skip-image-pull
)
[[ "$(git -C "$fixture" config core.hooksPath)" == "custom-hooks" ]]

git -C "$fixture" config --unset core.hooksPath
touch "$fixture/.git/hooks/pre-commit"
(
  cd "$fixture"
  "$repo_root/scripts/cloudflare-local/setup.sh" --skip-image-pull
)
if git -C "$fixture" config core.hooksPath; then
  echo "setup replaced the developer's own Git hooks" >&2
  exit 1
fi

: >"$COMMAND_LOG"
if (
  cd "$fixture"
  "$repo_root/scripts/cloudflare-local/setup.sh" --unknown-option
) >"$fixture/unknown.stdout" 2>"$fixture/unknown.stderr"; then
  echo "setup accepted an unknown option" >&2
  exit 1
fi
grep -Fq "unknown option: --unknown-option" "$fixture/unknown.stderr"
if [[ -s "$COMMAND_LOG" ]]; then
  echo "setup performed work before rejecting an unknown option" >&2
  exit 1
fi

cat >"$fixture/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >>"$COMMAND_LOG"
case " $* " in
  *" up -d postgres "*)
    exit 0
    ;;
  *" down --volumes postgres "*)
    exit 0
    ;;
  *" exec -T postgres pg_isready "*)
    count="$(cat "$PG_READY_COUNT")"
    count=$((count + 1))
    printf '%s\n' "$count" >"$PG_READY_COUNT"
    [[ "$count" -ne 2 ]]
    ;;
  *" exec -T postgres sh -c test -f "*)
    printf 'marker-checked\n' >>"$INIT_CHECKS"
    [[ "${INIT_MARKER_PRESENT:-1}" == 1 ]]
    ;;
  *" logs postgres "*)
    exit 0
    ;;
  *" exec -T postgres /local/migrate.sh "*)
    [[ "$(cat "$PG_READY_COUNT")" -ge 5 ]]
    touch "$MIGRATION_RAN"
    ;;
  *)
    printf 'unexpected docker invocation: %s\n' "$*" >&2
    exit 1
    ;;
esac
EOF
cat >"$fixture/bin/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$fixture/bin/docker" "$fixture/bin/sleep"
export PG_READY_COUNT="$fixture/pg-ready-count"
export MIGRATION_RAN="$fixture/migration-ran"
export INIT_CHECKS="$fixture/init-checks"
printf '0\n' >"$PG_READY_COUNT"
: >"$INIT_CHECKS"
"$repo_root/scripts/cloudflare-local/database.sh" start
[[ "$(cat "$PG_READY_COUNT")" == "5" ]]
[[ -f "$MIGRATION_RAN" ]]
[[ -s "$INIT_CHECKS" ]]

: >"$COMMAND_LOG"
if INIT_MARKER_PRESENT=0 "$repo_root/scripts/cloudflare-local/database.sh" start \
  >"$fixture/init.stdout" 2>"$fixture/init.stderr"; then
  echo "database startup accepted a missing initialization marker" >&2
  exit 1
fi
grep -Fq 'Run ./scripts/cloudflare-local/database.sh reset' "$fixture/init.stderr"
grep -Fq 'logs postgres' "$COMMAND_LOG"
if grep -Eq 'postgres (psql|/local/)' "$COMMAND_LOG"; then
  echo "database startup tried to reuse an uninitialized volume" >&2
  exit 1
fi

: >"$COMMAND_LOG"
printf '0\n' >"$PG_READY_COUNT"
rm -f "$MIGRATION_RAN"
"$repo_root/scripts/cloudflare-local/database.sh" reset
assert_logged "docker compose --project-directory $repo_root -f $repo_root/scripts/cloudflare-local/compose.yml down --volumes postgres"
[[ "$(cat "$PG_READY_COUNT")" == "5" ]]
[[ -f "$MIGRATION_RAN" ]]
if grep -Fq 'seed.sh' "$COMMAND_LOG"; then
  echo "database reset re-seeded a freshly initialized volume" >&2
  exit 1
fi

printf 'cloudflare local setup tests passed\n'
