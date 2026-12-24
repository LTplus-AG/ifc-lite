#!/bin/bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Vercel build for the ifclite.dev project (root directory: apps/landing).
# Assembles the deployed site into dist/:
#   dist/        <- the landing page, built by Vite (index.html, assets/, world/)
#   dist/wasm/   <- the engine the page's live demo loads, from @ifc-lite/wasm
#   dist/docs/   <- the mkdocs site built from ../../mkdocs.yml
# @ifc-lite/brand's mark renders go to the site-root icon paths.
#
# The project has "include source files outside of the root directory"
# enabled, so the workspace, ../../docs and ../../mkdocs.yml are present in the
# build container. Python 3 is available in the Vercel build image; the docs
# requirements use Node/pnpm for TypeDoc and Python for MkDocs.
#
# Locally: bash apps/landing/build-docs.sh (from anywhere) then serve
# apps/landing/dist. LANDING_ONLY=1 stops after the page itself.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
DIST="$HERE/dist"

# Read the package-manager version from its source of truth, not a second pin.
PNPM="$(node -p "require('$ROOT/package.json').packageManager")"

# 1. The workspace. The page needs Vite and three, the API reference needs all of it.
if [ ! -d "$HERE/node_modules/vite" ] || [ "${LANDING_ONLY:-}" != "1" ]; then
  (cd "$ROOT" && npx --yes "$PNPM" install --frozen-lockfile)
fi

# 2. The engine for the live demo: the published build of this commit, or the last one if npm does not have it yet.
#    No Rust needed. Delete public/wasm to fetch it again.
if [ ! -f "$HERE/public/wasm/ifc-lite_bg.wasm" ]; then
  (cd "$HERE" && node_modules/.bin/tsx scripts/engine.mjs)
fi

# 3. The page. Vite empties dist/ first and copies public/.
(cd "$HERE" && node node_modules/vite/bin/vite.js build)
cp "$HERE/robots.txt" "$HERE/sitemap.xml" "$HERE/manifest.json" "$DIST/"
cp -R "$HERE/samples" "$DIST/samples"

# 4. The mark, from the brand package rather than a copy in this folder.
MARK="$ROOT/packages/brand/mark"
mkdir -p "$DIST/icons" "$DIST/assets"
cp "$MARK/favicon.ico" "$DIST/favicon.ico"
cp "$MARK/mark-favicon.svg" "$DIST/favicon.svg"
cp "$MARK/mark-180.png" "$DIST/apple-touch-icon.png"
for size in 16 32 48 96 192 512; do
  cp "$MARK/mark-$size.png" "$DIST/icons/mark-$size.png"
done
# The old social preview keeps its published URL.
cp "$MARK/mark-1024.png" "$DIST/assets/logo.png"
# The fonts are bundled by Vite; their licences travel with them.
cp "$ROOT"/packages/brand/fonts/OFL-*.txt "$DIST/assets/"

if [ "${LANDING_ONLY:-}" = "1" ]; then
  echo "Built landing into $DIST (LANDING_ONLY: no API reference or docs)"
  exit 0
fi

# 5. The public API reference, from the same locked workspace used in CI.
(cd "$ROOT" && npx --yes "$PNPM" run docs:api)

# 6. Docs. The Vercel build image's system Python is externally managed
#    (PEP 668), so installs go into a throwaway venv.
VENV="$HERE/.venv-docs"
python3 -m venv "$VENV"
"$VENV/bin/pip" install --quiet --disable-pip-version-check -r "$ROOT/requirements-docs.txt"
"$VENV/bin/python" -m mkdocs build --strict -f "$ROOT/mkdocs.yml" -d "$DIST/docs"

echo "Built landing + docs into $DIST ($(du -sh "$DIST" | cut -f1))"
