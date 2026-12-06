#!/usr/bin/env bash
set -euo pipefail

metadata=${1:?image metadata JSON required}
sbom=${2:?CycloneDX SBOM required}
output_dir=${3:-$(mktemp -d)}
provenance_bundle=${4:-}
image=$(jq -r .image "$metadata")
digest=$(jq -r .digest "$metadata")
[[ -n "$image" && "$image" != null && "$digest" == sha256:* ]] || {
  echo "Invalid image metadata in $metadata" >&2
  exit 1
}
reference="$image@$digest"
mkdir -p "$output_dir"

test -s "$sbom"
if [[ -n "$provenance_bundle" ]]; then
  test -s "$provenance_bundle"
fi
identity="^https://github\\.com/${GITHUB_REPOSITORY}/\\.github/workflows/selfhost\\.yml@refs/(heads|tags)/.+$"
cosign verify "$reference" \
  --certificate-oidc-issuer=https://token.actions.githubusercontent.com \
  --certificate-identity-regexp="$identity" \
  --certificate-github-workflow-repository="$GITHUB_REPOSITORY" \
  --certificate-github-workflow-sha="$GITHUB_SHA" >/dev/null
gh attestation verify "oci://$reference" \
  --repo "$GITHUB_REPOSITORY" \
  --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/selfhost.yml" \
  --source-digest "$GITHUB_SHA" \
  --format json > "$output_dir/provenance-attestation.json"
gh attestation verify "oci://$reference" \
  --repo "$GITHUB_REPOSITORY" \
  --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/selfhost.yml" \
  --source-digest "$GITHUB_SHA" \
  --predicate-type https://cyclonedx.org/bom \
  --format json > "$output_dir/sbom-attestation.json"
