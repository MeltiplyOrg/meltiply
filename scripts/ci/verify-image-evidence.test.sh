#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
mkdir -p "$temporary/bin" "$temporary/out"

cat > "$temporary/metadata.json" <<'JSON'
{"image":"ghcr.io/meltiplyorg/meltiply-runtime","digest":"sha256:0123456789abcdef"}
JSON
printf '{"bomFormat":"CycloneDX"}\n' > "$temporary/sbom.cdx.json"
printf '{"mediaType":"application/vnd.dev.sigstore.bundle+json"}\n' > "$temporary/provenance.sigstore.json"

cat > "$temporary/bin/cosign" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$EVIDENCE_LOG_DIR/cosign.log"
SH
cat > "$temporary/bin/gh" <<'SH'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$EVIDENCE_LOG_DIR/gh.log"
printf '{}\n'
SH
chmod +x "$temporary/bin/cosign" "$temporary/bin/gh"

export EVIDENCE_LOG_DIR="$temporary"
export PATH="$temporary/bin:$PATH"
export GITHUB_REPOSITORY=MeltiplyOrg/meltiply
export GITHUB_SHA=0123456789abcdef0123456789abcdef01234567

"$repo_root/scripts/ci/verify-image-evidence.sh" \
  "$temporary/metadata.json" \
  "$temporary/sbom.cdx.json" \
  "$temporary/out" \
  "$temporary/provenance.sigstore.json"

test -s "$temporary/out/provenance-attestation.json"
test -s "$temporary/out/sbom-attestation.json"
grep -F 'verify ghcr.io/meltiplyorg/meltiply-runtime@sha256:0123456789abcdef' "$temporary/cosign.log" >/dev/null
grep -F -- "--certificate-github-workflow-repository=MeltiplyOrg/meltiply" "$temporary/cosign.log" >/dev/null
grep -F -- "--certificate-github-workflow-sha=$GITHUB_SHA" "$temporary/cosign.log" >/dev/null
test "$(wc -l < "$temporary/gh.log")" -eq 2
grep -F -- "--source-digest $GITHUB_SHA" "$temporary/gh.log" >/dev/null
grep -F -- "--predicate-type https://cyclonedx.org/bom" "$temporary/gh.log" >/dev/null
