#!/usr/bin/env bash
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

# ============================================================
# Test — the pre-merge gate test run
# ============================================================
# Contract:
#   * consumes build/ produced by build.sh (do not rebuild here)
#   * exit non-zero on any test failure
#   * emit junit.xml at the repo root when the tool supports it — both
#     templates pick it up as a test report
#
# A repo with no detectable tests FAILS this script rather than passing
# silently: never let an unverified change read as a verified one. Customize
# or delete the job if the repo genuinely has nothing to test.
# ============================================================

myci_log "test (${MYCI_PROJECT})"

# ============================================================
# CUSTOMIZE — this repo's real test run.
# ============================================================
# build.sh (npm ci + npm run typecheck) plus this script together run exactly
# what `npm run verify` runs, so CI equals `.myway.toml` [verify]
# (npm ci, npm run verify).
#
# node:test writes junit through NODE_OPTIONS (flags after the test path would
# be read as file names); the unit and smoke reports are merged into junit.xml.
npm ci
junit_opts="--test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination"
rm -f junit.xml build/junit-unit.xml build/junit-smoke.xml
mkdir -p build
NODE_OPTIONS="${junit_opts}=build/junit-unit.xml" npm run test:unit
NODE_OPTIONS="${junit_opts}=build/junit-smoke.xml" npm run test:smoke
{
  echo '<?xml version="1.0" encoding="utf-8"?>'
  echo '<testsuites>'
  for f in build/junit-unit.xml build/junit-smoke.xml; do
    grep -v -e '^<?xml' -e '<testsuites>' -e '</testsuites>' "$f"
  done
  echo '</testsuites>'
} > junit.xml
npm run check:budget
npm run check:tokens
npm run check:pack

myci_log "tests complete"
