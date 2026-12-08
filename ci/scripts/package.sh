#!/usr/bin/env bash
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

# ============================================================
# Package — assemble the final release/ directory
# ============================================================
# Everything under release/ ships: publish.sh uploads it (GitHub release
# assets / GitLab generic package registry / your own store).
# ============================================================

myci_log "packaging release artifacts (${MYCI_PROJECT})"

mkdir -p release

# ============================================================
# CUSTOMIZE — pi-freehand-ext ships one npm tarball (D28).
# package.json holds the train version X.Y.Z; the release/tag version is
# stamped in for the pack only, then package.json and package-lock.json are
# restored from git, so the committed files never change.
# ============================================================
VERSION="${RELEASE_VERSION:-${MYCI_TAG:-}}"
VERSION="${VERSION#v}"
[ -n "$VERSION" ] || myci_die "no release version (set RELEASE_VERSION, or run on a tag build)"

TRAIN_VERSION="$(node -p "require('./package.json').version")"
CORE="${VERSION%%-*}"
CORE="${CORE%%+*}"
if [ "$CORE" != "$TRAIN_VERSION" ]; then
  myci_die "X.Y.Z mismatch: release version ${VERSION} has core ${CORE}, but package.json version is ${TRAIN_VERSION}"
fi

restore_manifests() {
  git checkout -- package.json package-lock.json
}
trap restore_manifests EXIT

myci_log "stamping version ${VERSION} (package.json train ${TRAIN_VERSION})"
npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null

rm -f release/*.tgz
npm pack --pack-destination release/
restore_manifests
trap - EXIT

TARBALL="release/pi-freehand-ext-${VERSION}.tgz"
[ -f "$TARBALL" ] || myci_die "expected ${TARBALL} after npm pack"
myci_log "packed ${TARBALL}"

# Standard release papers ride along when present.
for file in README.md LICENSE CHANGELOG.md RELEASE_CHANGELOG.md VERSION; do
  if [ -f "$file" ]; then
    cp "$file" release/
  fi
done

myci_log "release directory:"
ls -lh release/

if [ -z "$(ls -A release/ 2>/dev/null)" ]; then
  myci_die "release/ is empty — customize ci/scripts/package.sh to copy this repo's artifacts"
fi
