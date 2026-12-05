#!/usr/bin/env bash
set -euo pipefail

case "${1:-}:$(uname -m)" in
  gitleaks:x86_64 | gitleaks:amd64)
    tool=gitleaks version=8.30.1 archive=gitleaks_8.30.1_linux_x64.tar.gz
    digest=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
    ;;
  gitleaks:aarch64 | gitleaks:arm64)
    tool=gitleaks version=8.30.1 archive=gitleaks_8.30.1_linux_arm64.tar.gz
    digest=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080
    ;;
  typos:x86_64 | typos:amd64)
    tool=typos version=1.35.5 archive=typos-v1.35.5-x86_64-unknown-linux-musl.tar.gz
    digest=723da6dad9662a0a50725b9d96a48a55801ae5d60852705e878d280abe354c76
    ;;
  typos:aarch64 | typos:arm64)
    tool=typos version=1.35.5 archive=typos-v1.35.5-aarch64-unknown-linux-musl.tar.gz
    digest=95d9e34fdae0ffb074eac4158c8ea8202a6759a585429e99848934997a6128b3
    ;;
  osv-scanner:x86_64 | osv-scanner:amd64)
    tool=osv-scanner version=2.7.1 archive=osv-scanner_linux_amd64
    digest=fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8
    ;;
  osv-scanner:aarch64 | osv-scanner:arm64)
    tool=osv-scanner version=2.7.1 archive=osv-scanner_linux_arm64
    digest=983d22fbad9724514e3fcc6acc83b5fa64c5ffa6b0d9f510028f22c1b223ff81
    ;;
  trivy:x86_64 | trivy:amd64)
    tool=trivy version=0.76.2 archive=trivy_0.76.2_Linux-64bit.tar.gz
    digest=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf
    ;;
  trivy:aarch64 | trivy:arm64)
    tool=trivy version=0.76.2 archive=trivy_0.76.2_Linux-ARM64.tar.gz
    digest=ab9d51f86e6a5fb936f605faff6b593ac51bc378fff4d3e8b9d58358b9c367c3
    ;;
  cosign:x86_64 | cosign:amd64)
    tool=cosign version=3.1.4 archive=cosign-linux-amd64
    digest=424e2c97d0b45fd7a6b608a87f090f35633f4c23ece5f092d48bba11aaf4bbfa
    ;;
  cosign:aarch64 | cosign:arm64)
    tool=cosign version=3.1.4 archive=cosign-linux-arm64
    digest=ade83b7aac62e131cacfe96d958948b2150cc9efec46a570a2649b8e27dedad2
    ;;
  *) echo "Usage: install-quality-tool.sh gitleaks|typos|osv-scanner|trivy|cosign (Linux x64/arm64)" >&2; exit 2 ;;
esac
[[ "$(uname -s)" == Linux ]] || { echo "Linux is required" >&2; exit 2; }
bin_dir="${QUALITY_TOOL_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$bin_dir"
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
case "$tool" in
  gitleaks) url="https://github.com/gitleaks/gitleaks/releases/download/v$version/$archive" ;;
  typos) url="https://github.com/crate-ci/typos/releases/download/v$version/$archive" ;;
  osv-scanner) url="https://github.com/google/osv-scanner/releases/download/v$version/$archive" ;;
  trivy) url="https://github.com/aquasecurity/trivy/releases/download/v$version/$archive" ;;
  cosign) url="https://github.com/sigstore/cosign/releases/download/v$version/$archive" ;;
esac
curl --fail --silent --show-error --location "$url" --output "$temporary/$archive"
printf '%s  %s\n' "$digest" "$temporary/$archive" | sha256sum --check
if [[ "$archive" == *.tar.gz ]]; then
  tar -xzf "$temporary/$archive" -C "$temporary" --no-same-owner
  install -m 755 "$temporary/$tool" "$bin_dir/$tool"
else
  install -m 755 "$temporary/$archive" "$bin_dir/$tool"
fi
case "$tool" in
  gitleaks) "$bin_dir/$tool" version ;;
  osv-scanner) "$bin_dir/$tool" --version ;;
  trivy) "$bin_dir/$tool" version ;;
  cosign) "$bin_dir/$tool" version ;;
  *) "$bin_dir/$tool" --version ;;
esac
