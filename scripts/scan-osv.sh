#!/usr/bin/env bash
# osv-scanner in Docker: vulnerable and malicious (MAL-) dependencies.
# Usage: scripts/scan-osv.sh <repo-dir>   → JSON on stdout
# Exit 0 = no vulns, 1 = vulns found (valid JSON), 128 = no lockfile/manifest found, other = error.
set -uo pipefail
dir="$(cd "${1:?usage: scan-osv.sh <repo-dir>}" && pwd)"
exec docker run --rm -v "$dir:/src:ro" ghcr.io/google/osv-scanner:latest \
  scan source --recursive --format json /src
