#!/usr/bin/env bash
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

# ============================================================
# Build — the pre-merge gate build (build-once)
# ============================================================
# Contract:
#   * exit non-zero on failure
#   * put everything test/package need under build/ — that directory is the
#     job artifact and flows to later jobs; nothing downstream rebuilds
# ============================================================

myci_log "build (${MYCI_PROJECT})"

# ============================================================
# CUSTOMIZE — this repo's real build.
# ============================================================
# pi-freehand-ext ships its TypeScript source with no build step (D29): the
# build is a typecheck plus the package tarball, kept under build/.
npm ci
npm run typecheck
mkdir -p build
npm pack --pack-destination build/

myci_log "build complete"
