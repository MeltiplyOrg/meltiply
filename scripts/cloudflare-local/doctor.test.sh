#!/usr/bin/env bash
set -euo pipefail

unset COMPOSE_PROJECT_NAME MELTIPLY_API_PORT MELTIPLY_FRONTEND_PORT \
  MELTIPLY_CLOUDFLARE_POSTGRES_PORT

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT HUP INT TERM

mkdir -p "$fixture/bin" "$fixture/scripts/cloudflare-local"
cp "$repo_root/scripts/cloudflare-local/doctor.sh" \
  "$fixture/scripts/cloudflare-local/doctor.sh"
cp "$repo_root/scripts/cloudflare-local/compose.sh" \
  "$fixture/scripts/cloudflare-local/compose.sh"
printf 'services: {}\n' >"$fixture/scripts/cloudflare-local/compose.yml"
chmod +x \
  "$fixture/scripts/cloudflare-local/doctor.sh" \
  "$fixture/scripts/cloudflare-local/compose.sh"

export COMMAND_LOG="$fixture/commands.log"
export STUB_DIR="$fixture/bin"
export PATH="$fixture/bin:$PATH"

cat >"$fixture/bin/node" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  --version)
    printf 'v24.18.0\n'
    ;;
  -e)
    printf '2.0.0-beta.88'
    ;;
  *)
    # development-host.mjs invocation: print loopback regardless of args.
    printf '127.0.0.1\n'
    ;;
esac
EOF

cat >"$fixture/bin/bun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == "--version" ]]; then
  printf '1.4.2\n'
  exit 0
fi
if [[ "${1:-}" == "run" && "${2:-}" == "--no-install" && "${3:-}" == "alchemy" ]]; then
  # doctor runs: alchemy --version | tail -n 1 | tr -d "[:space:]"
  printf 'alchemy v2.0.0-beta.88\n'
  exit 0
fi
printf 'bun %s\n' "$*" >>"${COMMAND_LOG:?}"
EOF

cat >"$fixture/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >>"${COMMAND_LOG:?}"
# Docker and HTTP scenario flags are independent inputs to the doctor probe.
# An empty state models a healthy daemon with nothing running; ${DOCKER_STATE:?}
# would fake a dead daemon and surface live-stack runs as toolchain errors.
state="${DOCKER_STATE:-}"
case "$*" in
  info|compose\ version)
    exit 0
    ;;
  info\ --format*)
    printf '%s\n' "${STUB_DOCKER_ARCH:-x86_64}"
    exit 0
    ;;
  buildx\ inspect*)
    printf 'Name:      default\nPlatforms: %s\n' "${STUB_BUILDX_PLATFORMS:-linux/amd64}"
    exit 0
    ;;
  compose\ --project-directory\ *--profile\ observability\ config\ --services)
    printf 'grafana\nloki\npostgres\nprometheus\npushgateway\ntempo\n'
    exit 0
    ;;
  compose\ --project-directory\ *config\ --services)
    printf 'postgres\n'
    exit 0
    ;;
  compose\ --project-directory\ *ps\ --status\ running*)
    if [[ "$state" == *"pg-running"* ]]; then
      printf 'meltiply-cloudflare-postgres-1\n'
    fi
    exit 0
    ;;
  compose\ --project-directory\ *exec\ -T*psql*)
    if [[ "$state" == *"pg-queries"* || "$state" == *"pg-ok"* ]]; then
      printf ' ?column? \n---------\n        1\n(1 row)\n'
      exit 0
    fi
    exit 1
    ;;
esac
exit 0
EOF

cat >"$fixture/bin/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
# shellcheck disable=SC2124
curl_argv="$*"
printf 'curl %s\n' "$curl_argv" >>"${COMMAND_LOG:?}"
state="${CURL_STATE:-}" # empty = every endpoint refuses
url="${@: -1}"

# respond <code> <body>: emit the status code when curl asked for --write-out,
# the body otherwise. Checks the captured top-level argv, not "$*", which
# inside a function only sees the function arguments.
respond() {
  local code=$1 body=${2:-}
  if [[ "$curl_argv" == *--write-out* ]]; then
    printf '%s' "$code"
  else
    printf '%s' "$body"
  fi
}

case "$url" in
  */api/v1/health)
    if [[ "$state" == *"api-up"* ]]; then
      respond 200 '{"status":"ok"}'
    else
      exit 7
    fi
    ;;
  */api/v1/ready)
    if [[ "$state" == *"api-ready"* ]]; then
      respond 200 '{"status":"ready"}'
    else
      respond 503 '{"status":"unavailable"}'
    fi
    ;;
  */src/main.tsx)
    if [[ "$state" == *"unbaked"* ]]; then
      printf 'import.meta.hot = {}'
    elif [[ "$state" == *"frontend-up"* ]]; then
      printf 'import.meta.env = {"APP_URL": "%s"}' "${STUB_BAKED_ORIGIN:-http://127.0.0.1:3000}"
    else
      exit 7
    fi
    ;;
  http://127.0.0.1:3000/)
    if [[ "$state" == *"frontend-up"* ]]; then
      respond 200 '<!doctype html>'
    else
      exit 7
    fi
    ;;
  *)
    if [[ "$state" == *"baked-origin-up"* && "$url" == "${STUB_BAKED_ORIGIN:-}"* ]]; then
      respond 200 '{"status":"ok"}'
    else
      exit 7
    fi
    ;;
esac
EOF

cat >"$fixture/bin/ss" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${SS_STATE:-}" == *"port8787-held"* ]]; then
  printf 'LISTEN 0 511 0.0.0.0:8787 0.0.0.0:* users:(("mystery",pid=4242,fd=9))\n'
fi
exit 0
EOF

cat >"$fixture/bin/cloudflared" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF

mkdir -p "$fixture/scripts/cloudflare-local"
cp "$repo_root/scripts/cloudflare-local/local-env.sh" \
  "$fixture/scripts/cloudflare-local/local-env.sh"
cp "$repo_root/scripts/cloudflare-local/container-runtime.sh" \
  "$fixture/scripts/cloudflare-local/container-runtime.sh"
cp "$repo_root/scripts/cloudflare-local/dev-tunnel.sh" \
  "$fixture/scripts/cloudflare-local/dev-tunnel.sh"
cat >"$fixture/.env" <<'EOF'
BETTER_AUTH_SECRET=test-auth-secret
MAIL_FROM_ADDRESS=auth@example.test
TOKEN_ENCRYPTION_KEY=test-key
APP_URL=http://127.0.0.1:3000
EOF
mkdir -p "$fixture/node_modules"
printf '{"devDependencies":{"alchemy":"2.0.0-beta.88"}}\n' >"$fixture/package.json"

mkdir -p "$fixture/.bin"
cat >"$fixture/.bin/tofu" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == version && "${2:-}" == -json ]]; then
  printf '{"terraform_version":"1.12.0"}\n'
  exit 0
fi
exit 0
EOF
chmod +x "$fixture/bin/node" "$fixture/bin/bun" "$fixture/bin/docker" \
  "$fixture/bin/curl" "$fixture/bin/ss" "$fixture/bin/cloudflared" \
  "$fixture/.bin/tofu"

cat >"$fixture/bin/uname" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  -m) printf '%s\n' "${STUB_ARCH:-x86_64}" ;;
  *) printf '%s\n' "${STUB_KERNEL:-Linux}" ;;
esac
EOF
chmod +x "$fixture/bin/uname"

export HOME="$fixture/home"
export TUNNEL_ORIGIN_CERT="$HOME/.cloudflared/cert.pem"
export MELTIPLY_CLOUDFLARED_BIN="$fixture/bin/cloudflared"
mkdir -p "$HOME" "$fixture/cgroup/docker"
export MELTIPLY_CGROUP_ROOT="$fixture/cgroup"
printf 'domain\n' >"$MELTIPLY_CGROUP_ROOT/cgroup.type"
printf 'domain\n' >"$MELTIPLY_CGROUP_ROOT/docker/cgroup.type"

run_doctor() {
  (cd "$fixture" && ./scripts/cloudflare-local/doctor.sh)
}

expect_output() {
  local file=$1 expected=$2 label=$3 base=${1%.*}
  if ! grep -Fq "$expected" "$file"; then
    printf 'doctor output missing %s in run: %s\n' "$label" "$expected" >&2
    printf 'captured stdout:\n' >&2
    cat "$base.stdout" >&2 2>/dev/null || true
    printf 'captured stderr:\n' >&2
    cat "$base.stderr" >&2 2>/dev/null || true
    exit 1
  fi
}

expect_status() {
  local expected=$1 label=$2
  if [[ "$code" != "$expected" ]]; then
    printf 'doctor exit status for %s was %s, expected %s\n' "$label" "$code" "$expected" >&2
    printf 'captured stderr:\n' >&2
    cat "$fixture/$label.stderr" >&2 2>/dev/null || true
    exit 1
  fi
}

expect_absent() {
  local file=$1 unexpected=$2 label=$3 base=${1%.*}
  if grep -Fq "$unexpected" "$file"; then
    printf 'doctor output unexpectedly contains (%s): %s\n' "$label" "$unexpected" >&2
    cat "$base.stdout" >&2 2>/dev/null || true
    cat "$base.stderr" >&2 2>/dev/null || true
    exit 1
  fi
}

export DOCKER_STATE="pg-running pg-queries"
export CURL_STATE="api-up api-ready frontend-up"
export SS_STATE=""
: >"$COMMAND_LOG"
code=0
run_doctor >"$fixture/r1.stdout" 2>"$fixture/r1.stderr" || code=$?
expect_status 0 r1
expect_output "$fixture/r1.stdout" '[ok] Node v24.18.0' toolchain
expect_output "$fixture/r1.stdout" '[ok] Alchemy 2.0.0-beta.88' alchemy-version
expect_output "$fixture/r1.stdout" '[ok] API Worker healthy' health
expect_output "$fixture/r1.stdout" '[ok] API Worker ready' ready
expect_output "$fixture/r1.stdout" '[ok] Frontend dev server serving' frontend
expect_output "$fixture/r1.stdout" 'fully healthy' summary
expect_output "$fixture/r1.stdout" '[ok] local container runtime can execute linux/amd64' container-runtime
expect_absent "$fixture/r1.stderr" '[error]' clean-stderr

export CURL_STATE="api-up api-ready frontend-up unbaked"
code=0
run_doctor >"$fixture/r1a.stdout" 2>"$fixture/r1a.stderr" || code=$?
expect_status 0 r1a
expect_output "$fixture/r1a.stdout" "the page's own origin" unbaked-loopback
code=0
APP_URL=https://app.example.test run_doctor >"$fixture/r1c.stdout" 2>"$fixture/r1c.stderr" || code=$?
expect_status 2 r1c
expect_output "$fixture/r1c.stdout" 'did not bake APP_URL=https://app.example.test' unbaked-public
export CURL_STATE="api-up api-ready frontend-up"

printf 'threaded\n' >"$MELTIPLY_CGROUP_ROOT/docker/cgroup.type"
code=0
run_doctor >"$fixture/r1b.stdout" 2>"$fixture/r1b.stderr" || code=$?
expect_status 0 r1b
expect_output "$fixture/r1b.stdout" "[note] $fixture/cgroup/docker/cgroup.type is threaded" cgroup-threaded
expect_output "$fixture/r1b.stdout" 'fully healthy' summary
expect_absent "$fixture/r1b.stderr" '[error]' clean-stderr
printf 'domain\n' >"$MELTIPLY_CGROUP_ROOT/docker/cgroup.type"

export DOCKER_STATE="pg-running pg-queries"
export CURL_STATE="frontend-up baked-origin-up"
export STUB_BAKED_ORIGIN="http://127.0.0.1:8787"
export SS_STATE="port8787-held"
code=0
run_doctor >"$fixture/r2.stdout" 2>"$fixture/r2.stderr" || code=$?
expect_status 2 r2
expect_output "$fixture/r2.stdout" 'could not refresh this view' cross-check
expect_output "$fixture/r2.stderr" 'live-stack problem(s)' summary-degraded

export STUB_ARCH="arm64"
export STUB_KERNEL="Darwin"
code=0
run_doctor >"$fixture/r2b.stdout" 2>"$fixture/r2b.stderr" || code=$?
expect_status 2 r2b
expect_output "$fixture/r2b.stdout" '[ok] local container runtime can execute linux/amd64' container-runtime
unset STUB_ARCH STUB_KERNEL
export STUB_ARCH="aarch64"
export STUB_KERNEL="Linux"
export STUB_DOCKER_ARCH="aarch64"
export STUB_BUILDX_PLATFORMS="linux/arm64, linux/amd64, linux/amd64/v2"
code=0
run_doctor >"$fixture/r2c.stdout" 2>"$fixture/r2c.stderr" || code=$?
expect_status 2 r2c
expect_output "$fixture/r2c.stdout" '[ok] local container runtime can execute linux/amd64' container-runtime

export STUB_BUILDX_PLATFORMS="linux/arm64"
code=0
run_doctor >"$fixture/r2d.stdout" 2>"$fixture/r2d.stderr" || code=$?
expect_status 2 r2d
expect_output "$fixture/r2d.stdout" '[note] no linux/amd64 execution on this aarch64 host' container-runtime
expect_output "$fixture/r2d.stderr" 'docker run --privileged --rm tonistiigi/binfmt --install amd64' remediation
export ALCHEMY_LOCAL_CONTAINER_PLATFORM=host
code=0
run_doctor >"$fixture/r2e.stdout" 2>"$fixture/r2e.stderr" || code=$?
expect_status 2 r2e
expect_output "$fixture/r2e.stdout" '[note] the media processor builds natively for aarch64' native-processor
expect_absent "$fixture/r2e.stderr" 'tonistiigi/binfmt' native-processor
unset ALCHEMY_LOCAL_CONTAINER_PLATFORM
unset STUB_ARCH STUB_KERNEL STUB_DOCKER_ARCH STUB_BUILDX_PLATFORMS
cat >"$fixture/bin/node" <<'EOF'
#!/usr/bin/env bash
case "${1:-}" in
  --version) printf 'v20.99.0\n' ;;
  -e) printf '2.0.0-beta.88' ;;
  *) printf '127.0.0.1\n' ;;
esac
EOF
chmod +x "$fixture/bin/node"
sed -i '/^BETTER_AUTH_SECRET=/d' "$fixture/.env"
export DOCKER_STATE=""
export CURL_STATE=""
export SS_STATE=""
code=0
run_doctor >"$fixture/r3.stdout" 2>"$fixture/r3.stderr" || code=$?
expect_status 1 r3
expect_output "$fixture/r3.stderr" '[error] Node v24.18.0' node-error
expect_output "$fixture/r3.stderr" '[error] root .env has Better Auth/mail/encryption configuration' env-error
expect_output "$fixture/r3.stderr" 'doctor found 2 error(s)' error-summary
cat >"$fixture/bin/node" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  --version)
    printf 'v24.18.0\n'
    ;;
  -e)
    printf '2.0.0-beta.88'
    ;;
  *)
    printf '127.0.0.1\n'
    ;;
esac
EOF
chmod +x "$fixture/bin/node"
printf 'BETTER_AUTH_SECRET=test-auth-secret\nWRANGLER_DEV_PORT=9999\n' >>"$fixture/.env"
export DOCKER_STATE="pg-running pg-queries"
export CURL_STATE="api-up api-ready frontend-up"
export SS_STATE=""
code=0
run_doctor >"$fixture/r4.stdout" 2>"$fixture/r4.stderr" || code=$?
expect_status 2 r4
expect_output "$fixture/r4.stdout" 'WRANGLER_DEV_PORT is no longer read; use MELTIPLY_API_PORT' renamed-env
expect_output "$fixture/r4.stdout" ':8787' default-port-kept

printf 'cloudflare local doctor tests passed\n'
