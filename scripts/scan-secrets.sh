#!/usr/bin/env bash
# gitleaks in Docker: secrets committed to the repo (whole git history).
# Usage: scripts/scan-secrets.sh <repo-dir>   → JSON array on stdout, secret values REDACTED
# Exit 0 = clean, 1 = leaks found, other = scanner error.
set -uo pipefail
dir="$(cd "${1:?usage: scan-secrets.sh <repo-dir>}" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
docker run --rm --user "$(id -u):$(id -g)" -v "$dir:/src:ro" -v "$out:/out" \
  ghcr.io/gitleaks/gitleaks:latest \
  git /src --redact --no-banner --log-level error \
  --report-format json --report-path /out/report.json >/dev/null 2>&1
code=$?
if [[ -s "$out/report.json" ]]; then cat "$out/report.json"; else echo "[]"; fi
exit "$code"
