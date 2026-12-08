#!/usr/bin/env bash
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

# ============================================================
# Publish — upload release/ to an artifact store
# ============================================================
# Default behavior (forge-native, zero config):
#   GitHub: attach every file under release/ to the forge release for the tag
#   GitLab: upload every file to the project's generic package registry
#           (Packages & Registries → Package Registry, name = project,
#            version = release version)
#
# CUSTOMIZE — after the forge-native upload, the npm tarball is published to
# the npm registry with trusted publishing (see the npm section below).
# Contract: exit non-zero when an upload fails; never report success without
# artifacts actually landing.
# ============================================================

# Version chain: create_release_tag.sh dotenv → tag pipeline → latest semver tag.
VERSION="${RELEASE_VERSION:-${MYCI_TAG:-}}"
if [ -z "$VERSION" ]; then
  VERSION="$(git tag --sort=-creatordate | grep -E "$MYCI_SEMVER_RE" | head -1 || true)"
fi
[ -n "$VERSION" ] || myci_die "no version detected (RELEASE_VERSION, tag, or semver git tag)"
TAG="${RELEASE_TAG:-$VERSION}"

if [ ! -d release ] || [ -z "$(ls -A release/ 2>/dev/null)" ]; then
  myci_log "release/ is empty — nothing to publish (normal for library-only or service repos)"
  exit 0
fi

myci_log "publishing release/ (${MYCI_PROJECT} ${VERSION}, forge: ${MYCI_FORGE})"

case "$MYCI_FORGE" in
  github)
    # The release was created by create_release.sh; attach the artifacts.
    gh release upload "$TAG" release/* --clobber
    myci_log "artifacts attached to GitHub release '${TAG}'"
    ;;
  gitlab)
    while IFS= read -r -d '' file; do
      name="$(basename "$file")"
      url="${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/packages/generic/${MYCI_PROJECT}/${VERSION}/${name}"
      myci_log "uploading ${file} -> ${url}"
      status=$(curl --silent --output /dev/null --write-out '%{http_code}' \
        --header "JOB-TOKEN: ${CI_JOB_TOKEN}" \
        --upload-file "$file" "$url") || status="000"
      if [ "$status" != "200" ] && [ "$status" != "201" ]; then
        myci_die "upload of '${name}' failed (HTTP ${status})"
      fi
    done < <(find release -type f -print0)
    myci_log "artifacts uploaded to the GitLab generic package registry (${MYCI_PROJECT}/${VERSION})"
    ;;
  local)
    myci_log "local run — skipping publish"
    ;;
esac

# --- npm: trusted publishing (D11) ---------------------------------------
# Runs on GitHub Actions (OIDC via `id-token: write`; npm adds provenance; no
# NODE_AUTH_TOKEN), or anywhere with NPM_DRY_RUN=1, which only prints the
# command. A local run without NPM_DRY_RUN never publishes.
# npm publishing is opt-in: it runs only when NPM_PUBLISH=1 (the repository
# variable NPM_PUBLISH, passed in by release.yml). Without it a release ships
# the GitHub release and its tarball only, and `pi install git:...` is the
# install path.
NPM_PACKAGE="pi-freehand-ext"
if [ "$MYCI_FORGE" = "github" ] && [ "${NPM_PUBLISH:-}" != "1" ] && [ "${NPM_DRY_RUN:-}" != "1" ]; then
  myci_log "NPM_PUBLISH is not 1 — skipping npm publish"
elif [ "$MYCI_FORGE" = "github" ] || [ "${NPM_DRY_RUN:-}" = "1" ]; then
  NPM_VERSION="${VERSION#v}"
  case "$NPM_VERSION" in
    *-*) DIST_TAG="next" ;;
    *)   DIST_TAG="latest" ;;
  esac
  PUBLISHED="$(npm view "${NPM_PACKAGE}@${NPM_VERSION}" version 2>/dev/null || true)"
  if [ "$PUBLISHED" = "$NPM_VERSION" ]; then
    myci_log "${NPM_PACKAGE}@${NPM_VERSION} already published, skipping"
  else
    TARBALL="release/${NPM_PACKAGE}-${NPM_VERSION}.tgz"
    NPM_CMD=(npm publish "$TARBALL" --tag "$DIST_TAG" --access public)
    if [ "${NPM_DRY_RUN:-}" = "1" ]; then
      myci_log "NPM_DRY_RUN=1 — would run: ${NPM_CMD[*]}"
    else
      [ -f "$TARBALL" ] || myci_die "${TARBALL} not found — run package.sh first"
      "${NPM_CMD[@]}"
      myci_log "published ${NPM_PACKAGE}@${NPM_VERSION} under dist-tag '${DIST_TAG}'"
    fi
  fi
else
  myci_log "local run — skipping npm publish (set NPM_DRY_RUN=1 to print the command)"
fi

myci_log "publish complete"
