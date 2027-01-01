#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Vercel `buildCommand` entry point.
#
# Pairs with scripts/vercel-install.sh. The install phase bootstraps
# rustup at Vercel's pre-set RUSTUP_HOME=/rust, but those environment
# variables don't propagate to this phase by default — `rustup run`
# from turbo subprocesses falls back to ~/.rustup, finds nothing, and
# reports "toolchain not installed" (observed on iad1 in the first
# deploys of fix/issue-654-catia-header-hash).
#
# Re-export the same locations here so every subprocess turbo spawns
# (wasm-pack, cargo, rustup run …) sees a consistent toolchain location.
# Note: NOT using `set -e` here. The diagnostic command -v probes below
# can return non-zero (e.g. when wasm-pack isn't on PATH yet because the
# install script's PATH export didn't carry over), and we want the script
# to continue and let turbo emit its own clearer error rather than dying
# silently inside a command substitution.
set -uo pipefail

# Vercel's build image pre-installs rustup under /rust. Local CI / GHA
# uses ~/.cargo + ~/.rustup. Set both prefixes; the second one wins
# silently if /rust isn't there. Either way `command -v rustup` finds
# the binary on PATH and `rustup run` finds the toolchain in HOME.
if [ -d "/rust" ]; then
  export RUSTUP_HOME="/rust"
  export CARGO_HOME="/rust"
  export PATH="/rust/bin:$PATH"
fi

if [ -f "$HOME/.cargo/env" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
fi
export PATH="$HOME/.cargo/bin:$PATH"

# Park cargo's target/ in Vercel's persistent build-cache mount so
# incremental Rust compiles survive across deploys. Vercel preserves
# the contents of `/vercel/cache/` between successive builds of the
# same project. Falls back to the workspace's default ./target when
# the directory isn't writable (local CI runners, GHA, etc.).
if mkdir -p "/vercel/cache/cargo-target" 2>/dev/null; then
  export CARGO_TARGET_DIR="/vercel/cache/cargo-target"
  echo "🦀 CARGO_TARGET_DIR=$CARGO_TARGET_DIR (persistent across Vercel deploys)"
else
  echo "🦀 CARGO_TARGET_DIR unset (no writable Vercel cache dir; using ./target)"
fi

# Surface Turbo Remote Cache status in the deploy log. Cache hits show
# up as "FULL TURBO" in turbo's banner; if you don't see them, set
# TURBO_TEAM + TURBO_TOKEN in the Vercel project env.
if [ -n "${TURBO_TOKEN:-}" ] && [ -n "${TURBO_TEAM:-}" ]; then
  echo "🚀 Turbo Remote Cache enabled (team=$TURBO_TEAM)"
else
  echo "⚠️  Turbo Remote Cache NOT configured — every deploy will rebuild WASM from source."
  echo "   Set TURBO_TEAM + TURBO_TOKEN in the Vercel project env to enable."
fi

# WASM build memory: the release profile uses FAT LTO (whole-program link held
# in memory) when wasm-pack compiles ifc-lite-wasm from source. On a rust-touching
# branch (no Turbo cache hit) that OOMs Vercel's 8 GB build container, which
# silently drops the static SPA → the deploy is READY but every route 404s.
# THIN LTO removes the whole-program link and fixes the OOM on its own; do NOT
# also raise codegen-units (it measurably slows the exact-CSG hot path — less
# cross-unit inlining — enough to trip the viewer's 40s geometry-stream watchdog
# on heavy models, see 29954270). Keep the profile's codegen-units=1. Vercel-only:
# this script doesn't run for main's prebuilt-WASM path, the npm bundle, or local/
# CI builds. `:-` so an explicit Vercel project env can still override.
export CARGO_PROFILE_RELEASE_LTO="${CARGO_PROFILE_RELEASE_LTO:-thin}"
echo "🦀 Vercel WASM build: LTO=$CARGO_PROFILE_RELEASE_LTO codegen-units=1 (thin-LTO fixes the build-container OOM; codegen-units stays 1 for runtime CSG speed)"

echo "🏗️  Vercel build phase"
echo "   HOME=$HOME  PWD=$PWD"
RUSTUP_BIN=$(command -v rustup 2>/dev/null || true)
CARGO_BIN=$(command -v cargo 2>/dev/null || true)
WASM_PACK_BIN=$(command -v wasm-pack 2>/dev/null || true)
echo "   rustup:    ${RUSTUP_BIN:-MISSING}"
echo "   cargo:     ${CARGO_BIN:-MISSING}"
echo "   wasm-pack: ${WASM_PACK_BIN:-MISSING}"
echo "   RUSTUP_HOME=${RUSTUP_HOME:-<unset>}"
echo "   CARGO_HOME=${CARGO_HOME:-<unset>}"
echo "   PATH=$PATH"

# Filter passed by caller (defaults to the main viewer app). Each Vercel
# project supplies its own filter so the same script powers both
# apps/viewer and apps/viewer-embed.
FILTER="${1:-@ifc-lite/viewer...}"
echo "   filter:    $FILTER"

# Never allow Turbo Remote Cache to replay a no-wasm-pack soft-skip build for
# @ifc-lite/wasm or @ifc-lite/tiles3d (#15978). Both tasks key on
# IFC_LITE_REQUIRE_WASM_RUNTIME and IFC_LITE_REQUIRE_FRESH_WASM in turbo.json:
# - Every Vercel deploy through this script (apps/viewer and apps/viewer-embed)
#   requires complete WASM runtime artifacts (IFC_LITE_REQUIRE_WASM_RUNTIME=1),
#   separating its Turbo cache bucket from wasm-free typecheck/soft-skip runs.
# - When vercel-install.sh took the from-source path (or wasm-pack is present
#   without a prebuilt-install marker), also require a fresh wasm-pack build
#   (IFC_LITE_REQUIRE_FRESH_WASM=1) so neither a soft-skip nor an incomplete
#   on-disk artifact can mask a missing/failing Rust compile.
# - When vercel-install.sh took the prebuilt-tag fast path, keep
#   IFC_LITE_REQUIRE_FRESH_WASM unset so turbo reuses the verified prebuilt
#   runtime installed during installCommand while still refusing soft-skip hits.
WASM_MODE=""
if [ -f ".cache/vercel-wasm-mode" ]; then
  WASM_MODE="$(tr -d '[:space:]' < .cache/vercel-wasm-mode)"
fi
export IFC_LITE_REQUIRE_WASM_RUNTIME=1
if [ "$WASM_MODE" = "prebuilt" ]; then
  echo "🅰  WASM build mode: prebuilt (IFC_LITE_REQUIRE_WASM_RUNTIME=1; prebuilt-tag fast path)"
elif [ "$WASM_MODE" = "source" ] || [ -n "$WASM_PACK_BIN" ]; then
  export IFC_LITE_REQUIRE_FRESH_WASM="${IFC_LITE_REQUIRE_FRESH_WASM:-1}"
  echo "🦀 WASM build mode: source (IFC_LITE_REQUIRE_WASM_RUNTIME=1 IFC_LITE_REQUIRE_FRESH_WASM=$IFC_LITE_REQUIRE_FRESH_WASM)"
else
  echo "🦀 WASM build mode: runtime-required (IFC_LITE_REQUIRE_WASM_RUNTIME=1)"
fi

# ── PostHog source maps ─────────────────────────────────────────────────────
# Production stack traces are unreadable without them: every frame in error
# tracking reads "Could not find sourcemap for source url", so diagnosing a
# crash has meant hand-fetching the deployed bundle from its immutable
# deployment URL and decoding line/column by hand.
#
# Strictly opt-in: map generation costs build time + memory, and this builder is
# tight enough that the WASM link has OOM'd it before. So we only turn it on
# when a CLI key is actually present, i.e. only when the maps will be uploaded
# and then deleted. With no key, nothing changes from today's build at all.
#
# AND only on a machine that can afford them (#5132): generating the maps is
# the bundler's largest native allocation, and on the basic 8 GB builder it is
# what OOM-kills vite at "rendering chunks" even with the heap capped below.
# scripts/lib/vercel-sourcemaps.sh holds the rule (keys present AND >= 12 GB
# of RAM, or VERCEL_SOURCEMAPS=1/0 to force either way) so an Enhanced builder
# gets symbolicated traces back without another code change.
#
# Required Vercel project env to enable:
#   POSTHOG_CLI_API_KEY   personal API key (phx_...) with
#                         `error tracking write` + `organization read` scopes
#                         -> https://eu.posthog.com/settings/user-api-keys
#   POSTHOG_CLI_ENV_ID    PostHog project id (199147)
#   POSTHOG_CLI_HOST      https://eu.posthog.com   (EU cloud)
# shellcheck source=lib/vercel-sourcemaps.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/vercel-sourcemaps.sh"
SOURCEMAPS_ON=0
if configure_vercel_sourcemaps; then
  SOURCEMAPS_ON=1
fi

# ── Node heap for the viewer bundle ─────────────────────────────────────────
# Vite/rolldown bundles ~8k modules into ~150 chunks (+ source maps when the
# PostHog key is present). V8 sizes its default old-space heap from physical
# RAM (~1/4), so on Vercel's basic 4-core / 8 GB builder the vite process is
# capped near 2 GB regardless of what the container has left. Right at that
# cap V8 stops making progress and spends its time in GC: production build
# 1dSjtdoa7Zz8fzbXk24xyfwEY5ew (13a04c0, issue #4990) went silent at
# "rendering chunks..." 5m42s in and was killed at the 45-minute ceiling;
# the build before it (2hy8k6erjQV7Cm3VRVanatJbS5nB, 6c01865) died with
# exit 137 in the same phase and only passed on a retry.
#
# Raise the cap so the heap can use the RAM that is actually free by the time
# vite runs — the WASM build and every tsc task finish first (turbo dependency
# order), so the bundler is alone in the container. 5 GB leaves ~3 GB for
# rolldown's native side and the OS on the 8 GB machine; on a larger builder
# the cap is simply not reached. NODE_OPTIONS is inherited by every node
# process turbo spawns (it is a limit, not a reservation), and is listed in
# turbo.json `globalPassThroughEnv` so strict env mode forwards it without
# touching task hashes. Set VERCEL_NODE_MAX_OLD_SPACE_MB in the project env to
# override. A --max-old-space-size already in NODE_OPTIONS is kept only when
# it fits that budget: Vercel's own build image exports
# `--max_old_space_size=8192`, and deferring to it put an 8 GB heap ceiling in
# an 8 GB container — V8 never throttled and the kernel OOM-killed vite at
# "rendering chunks" (exit 137) on 51c36ecd9 / 707cc22a0 / 6c01865b8 (#5132).
# shellcheck source=lib/vercel-node-heap.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/vercel-node-heap.sh"
configure_vercel_node_heap

# ── Retained geometry engine (#7955, the opt-in Settings choice) ────────────
# Vercel cannot build SMLib (it needs the pinned usd-brep SDK and emsdk), so the
# engine is built by .github/workflows/retained-engine.yml from a release tag and
# attached to that GitHub Release; apps/viewer/retained-engine.lock.json pins its
# SHA-256. With a lock, fetch and verify it, build the viewer as
# VITE_RETAINED_GEOMETRY=lazy (retained code only in lazy chunks) and install the
# engine beside it after the build. A failed verification fails the deploy; an
# engine whose API no longer matches this commit (exit 3) builds exact-only, which
# is the viewer without the setting. No lock: today's exact-only build, unchanged.
RETAINED_LOCK="$PWD/apps/viewer/retained-engine.lock.json"
RETAINED_ENGINE_DIR=""
if [ "$FILTER" = "@ifc-lite/viewer..." ] && [ -f "$RETAINED_LOCK" ]; then
  retained_sha=$(node -p "require(process.argv[1]).archiveSha256" "$RETAINED_LOCK")
  RETAINED_ENGINE_DIR="${TMPDIR:-/tmp}/ifc-lite-retained-engine-${retained_sha:0:12}"
  rm -rf "$RETAINED_ENGINE_DIR"
  node scripts/fetch-retained-engine.mjs --lock "$RETAINED_LOCK" --out "$RETAINED_ENGINE_DIR"
  fetch_status=$?
  if [ $fetch_status -eq 0 ]; then
    export VITE_RETAINED_GEOMETRY=lazy
    export IFCLITE_RETAINED_ENGINE="$RETAINED_ENGINE_DIR"
    echo "🧩 Retained engine verified: building the viewer with the opt-in retained kernel"
  elif [ $fetch_status -eq 3 ]; then
    RETAINED_ENGINE_DIR=""
    echo "⚠️  Pinned retained engine does not match this commit's engine API: building exact-only (no kernel setting)."
  else
    echo "❌ Pinned retained engine failed verification (exit $fetch_status); refusing to deploy"
    exit 1
  fi
fi

# ── Google Maps attribution logo (#14678) ───────────────────────────────────
# Google's outlined logo is a trademark and is gitignored (not carried in this
# repository). When a Vercel viewer build is configured with VITE_GOOGLE_MAPS_KEY,
# download Google's official attribution assets archive, verify its SHA-256, and
# extract ONLY GoogleMaps_Logo_WithDarkOutline.svg unchanged into
# apps/viewer/public/assets/google-maps-logo-outlined.svg via temp file + atomic
# rename. On download or checksum failure, warn and continue with text fallback.
GOOGLE_MAPS_LOGO_DEST="apps/viewer/public/assets/google-maps-logo-outlined.svg"
GOOGLE_MAPS_LOGO_FETCHED=0
if [ "$FILTER" = "@ifc-lite/viewer..." ] && [ -n "${VITE_GOOGLE_MAPS_KEY:-}" ] && [ -n "${VITE_GOOGLE_MAPS_KEY//[[:space:]]/}" ]; then
  # shellcheck source=lib/vercel-google-maps-logo.sh
  . "$(dirname "${BASH_SOURCE[0]}")/lib/vercel-google-maps-logo.sh"
  if fetch_vercel_google_maps_logo "$GOOGLE_MAPS_LOGO_DEST"; then
    GOOGLE_MAPS_LOGO_FETCHED=1
    echo "🗺️  Google Maps attribution logo verified and staged at $GOOGLE_MAPS_LOGO_DEST"
  fi
fi

npx turbo build --filter="$FILTER"
build_status=$?

# If Turbo restored a cached viewer dist without the gitignored logo file, copy
# the freshly verified logo into dist atomically so the deployment serves it.
if [ $build_status -eq 0 ] && [ "$GOOGLE_MAPS_LOGO_FETCHED" = "1" ] && [ -d "apps/viewer/dist" ] && [ ! -f "apps/viewer/dist/assets/google-maps-logo-outlined.svg" ]; then
  mkdir -p "apps/viewer/dist/assets"
  tmp_dist_logo="apps/viewer/dist/assets/.google-maps-logo-outlined.svg.tmp-$$"
  if cp "$GOOGLE_MAPS_LOGO_DEST" "$tmp_dist_logo" && mv -f "$tmp_dist_logo" "apps/viewer/dist/assets/google-maps-logo-outlined.svg"; then
    echo "🗺️  Google Maps attribution logo copied into apps/viewer/dist/assets/"
  else
    rm -f "$tmp_dist_logo"
    echo "⚠️  Failed to stage Google Maps attribution logo into apps/viewer/dist/assets/ — continuing with text fallback"
  fi
fi

# Verify required @ifc-lite/wasm runtime artifacts (core, extras, and every
# declared pkg-* payload such as solar) alongside BOTH tiles3d context runtime
# assets (binary + JS glue) (#15978, #14696). Both Vercel viewer filters
# (@ifc-lite/viewer... and @ifc-lite/viewer-embed...) depend on @ifc-lite/tiles3d,
# so require these unconditionally even if packages/tiles3d/dist was never emitted
# or restored.
if [ $build_status -eq 0 ]; then
  if ! node scripts/run-build-wasm.mjs --verify-runtime; then
    echo "❌ packages/wasm is missing required runtime artifacts; refusing to deploy"
    exit 1
  fi
  for tiles3d_asset in \
    packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm \
    packages/tiles3d/dist/metadata-wasm/ifc_lite_context.js; do
    if [ ! -f "$tiles3d_asset" ] || [ ! -s "$tiles3d_asset" ]; then
      echo "❌ missing or empty required tiles3d context runtime asset ($tiles3d_asset); refusing to deploy"
      exit 1
    fi
  done
fi

# Upload + strip. `sourcemap process` injects a chunk id, uploads, and with
# --delete-after removes the .map files AND strips the sourceMappingURL
# comments, so maps are never served to users. Release version is the same
# 12-char sha the viewer stamps on every event as `app_build_sha`, so symbol
# sets line up with the events they symbolicate.
#
# Never fails the deploy: symbolication is diagnostics, not correctness. But we
# ALWAYS sweep leftover maps out of the output afterwards — a failed upload must
# not silently publish them.
OUT_DIR="apps/viewer/dist"
if [ $build_status -eq 0 ] && [ "$SOURCEMAPS_ON" = 1 ] && [ -n "${POSTHOG_CLI_API_KEY:-}" ] && [ -n "${POSTHOG_CLI_ENV_ID:-}" ] && [ -d "$OUT_DIR" ]; then
  # Every worker chunk vite-plugin-top-level-await wraps is re-printed by SWC after the
  # bundler ran, which drops the trailing `//# sourceMappingURL=` comment (the
  # map itself is kept in step by our patch to that plugin). posthog-cli documents that it
  # locates maps via that comment (see its --public-path-prefix flag: "we need
  # to ignore it while searching for them"), so add the comment for any chunk
  # that has a sibling map. Pairing is then guaranteed by construction instead
  # of relying on an unverified filename-convention fallback. `--delete-after`
  # strips these comments again after upload, so nothing ships with a dangling
  # reference.
  node scripts/add-sourcemap-refs.mjs "$OUT_DIR"
  RELEASE_VERSION="$(printf '%.12s' "${VERCEL_GIT_COMMIT_SHA:-${GITHUB_SHA:-dev}}")"
  echo "🗺️  Uploading source maps (release ${RELEASE_VERSION})…"
  pnpm exec posthog-cli sourcemap process \
    --directory "$OUT_DIR" \
    --release-name ifc-lite-viewer \
    --release-version "$RELEASE_VERSION" \
    --delete-after || echo "⚠️  Source-map upload failed — continuing (deploy is unaffected)"
fi

# Belt and braces: whatever happened above, no .map may reach the CDN.
if [ -d "$OUT_DIR" ]; then
  leftover=$(find "$OUT_DIR" -name '*.map' -type f 2>/dev/null | wc -l | tr -d ' ')
  if [ "$leftover" != "0" ]; then
    echo "🗺️  Removing $leftover source map(s) from the output (not for public serving)"
    find "$OUT_DIR" -name '*.map' -type f -delete 2>/dev/null || true
    # The maps are gone, so any surviving reference now points at nothing and
    # would 404 for anyone with devtools open. Strip them (this only runs when
    # the upload did not, since --delete-after already removes both).
    node scripts/add-sourcemap-refs.mjs "$OUT_DIR" --strip || true
  fi
fi

# Engine files go in last: after the source-map sweep, and only into a build
# whose startup graph the installer has just proven retained-free.
if [ $build_status -eq 0 ] && [ -n "$RETAINED_ENGINE_DIR" ]; then
  node scripts/install-retained-engine.mjs --dist "$PWD/$OUT_DIR" --engine "$RETAINED_ENGINE_DIR" --lock "$RETAINED_LOCK" || build_status=1
fi

# Vercel Skew Protection is integrated by the repository-root middleware. It
# sets __vdpl in the document response headers, before the HTML preload scanner
# can request a content-hashed entry, worker, or WASM asset. Do not move the pin
# back into index.html: the client-side SameSite=Strict implementation raced the
# preload scanner on cross-site navigation and caused the #1457 blank page.
#
# That Path=/ pin is browser-wide, and every real navigation is served by the
# LATEST deployment, so it cannot keep an older tab's lazy assets routed (#4886).
# With Skew Protection on, the viewer build therefore writes its assets to
# assets/<VERCEL_DEPLOYMENT_ID>/ and the middleware adds a pin scoped to that
# directory; see scripts/lib/deployment-assets-dir.mjs.

exit $build_status
