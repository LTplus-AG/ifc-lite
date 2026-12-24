#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Exit 0 when the published @ifc-lite/tiles3d carries a context WASM built from
# this checkout's sources, 1 on any doubt. Diagnostics go to stderr.
#
# The second half of the prebuilt question: @ifc-lite/wasm does not contain the
# tiles3d context WASM, so a checkout that matches only its tag still needs
# wasm-pack (#14696). Read by scripts/ci-wasm-prebuilt-eligible.sh and
# scripts/vercel-install.sh, after their own check of @ifc-lite/wasm.
#
# Usage: context-wasm-prebuilt-eligible.sh [remote]   (default: origin)
set -uo pipefail

log() { echo "$@" >&2; }
REMOTE="${1:-origin}"
# Decides the wasm-pack flags of this one binary, so it counts here although
# scripts/wasm-build-inputs.txt marks it cache-only for the npm engine.
BUILD_SCRIPT="packages/tiles3d/scripts/build-metadata-wasm.mjs"

VERSION="$(node -p "require('./packages/tiles3d/package.json').version" 2>/dev/null || true)"
[ -n "${VERSION}" ] || { log "🛠  tiles3d version unreadable: build from source."; exit 1; }
TAG="@ifc-lite/tiles3d@${VERSION}"

PATHS=()
while IFS= read -r _line; do
  PATHS+=("${_line}")
done < <(node scripts/ci-wasm-cache.mjs published-paths || true)
if [ "${#PATHS[@]}" -eq 0 ] || [ ! -f "${BUILD_SCRIPT}" ]; then
  log "🛠  The context WASM's build inputs are unreadable: build from source."
  exit 1
fi

_tag_present() { git rev-parse -q --verify "refs/tags/${TAG}^{commit}" >/dev/null 2>&1; }
if ! _tag_present; then
  git fetch --depth=1 "${REMOTE}" "+refs/tags/${TAG}:refs/tags/${TAG}" >&2 || true
fi
_tag_present || { log "🛠  Release tag ${TAG} not reachable in this clone: build from source."; exit 1; }

if git diff --quiet "refs/tags/${TAG}" HEAD -- "${PATHS[@]}" "${BUILD_SCRIPT}"; then
  log "🅰  Context WASM source identical to ${TAG}."
  exit 0
fi
log "🛠  Context WASM sources changed since ${TAG}: build from source."
exit 1
