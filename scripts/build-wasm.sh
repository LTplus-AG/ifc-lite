#!/bin/bash
set -e

# Get script directory and root directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

cd "$ROOT_DIR"

# Source cargo environment if available (adds cargo to PATH)
if [ -f "$HOME/.cargo/env" ]; then
  source "$HOME/.cargo/env"
fi

echo "🦀 Building IFC-Lite WASM..."

# The wasm build rebuilds `std` from source (needed for the panic_abort-only
# single-thread bundle, and for the atomics-enabled threaded bundle below).
# This used to live in `.cargo/config.toml`'s `[unstable] build-std`, but that
# table applies to every `cargo` invocation in the workspace, not just wasm
# ones — including plain host builds with no `--target` at all — and collided
# with `[profile.release] panic = "abort"` there (duplicate `core` lang item).
# Scope it to this script only via the env var equivalent of
# `unstable.build-std`, so host builds (`cargo test --release`, etc.) never
# see it.
export CARGO_UNSTABLE_BUILD_STD="std,panic_abort"
# Path-independent bytes: panic locations would otherwise embed the checkout,
# cargo registry and toolchain paths of whatever machine built the wasm, so the
# raw size the `engine-wasm-bytes` ratchet gates would differ between hosted
# and self-hosted runners (different checkout paths) and from a local build.
# Cargo's trim-paths (the env equivalent of `-Z trim-paths` plus the profile's
# `trim-paths = "all"`) rewrites them to package-relative and `/rustc/<hash>`
# forms, as for `std` itself; it also keeps local paths out of published wasm.
export CARGO_UNSTABLE_TRIM_PATHS=true
export CARGO_PROFILE_RELEASE_TRIM_PATHS=all
# Seed-independent bytes: on wasm32, arrow-array and parquet turn on ahash's
# `compile-time-rng`, so ahash bakes `const_random!` seeds into the GeoParquet
# payload (pkg-geoparquet), and const-random draws them from the OS RNG at
# every compile unless CONST_RANDOM_SEED is set (it reads it with
# `option_env!`, which rustc tracks, so cargo rebuilds when it changes).
# Without it no two builds matched and the WASM build cache's strict compare
# failed on every push to main. The seed is readable in the published wasm
# either way, so pinning it costs nothing. Exported here, not in
# .cargo/config.toml [env]: that file is a digested input of the committed
# imported-geometry artifact (scripts/build-imported-geometry.mjs).
export CONST_RANDOM_SEED=ifc-lite-reproducible-wasm

# Build with wasm-pack
echo "📦 Running wasm-pack..."

# Find wasm-pack - check PATH first, then cargo bin directory.
#
# Soft-skip path (#654, #952). The wasm *runtime* (ifc-lite_bg.wasm /
# ifc-lite.js) is NOT committed — it's gitignored and rebuilt from rust/** on
# every Rust-capable host. The *type surface* (pkg/ifc-lite.d.ts) IS committed
# so type-checking never needs Rust. Environments without a Rust toolchain —
# e.g. a contributor who doesn't touch Rust, or a typecheck-only lane — should
# rebuild from source when possible but soft-skip when not, so a missing
# wasm-pack doesn't hard-fail `turbo build` / `turbo typecheck`. (CI's build
# job and Vercel do install Rust and rebuild from source.)
EXPECTED_DTS="packages/wasm/pkg/ifc-lite.d.ts"
EXPECTED_WASM="packages/wasm/pkg/ifc-lite_bg.wasm"
EXPECTED_EXTRAS_WASM="packages/wasm/pkg-extras/ifc-lite-extras_bg.wasm"
EXPECTED_JS="packages/wasm/pkg/ifc-lite.js"
EXPECTED_EXTRAS_JS="packages/wasm/pkg-extras/ifc-lite-extras.js"

has_stitched_runtime() {
  [ -s "$EXPECTED_WASM" ] && [ -s "$EXPECTED_EXTRAS_WASM" ] &&
    [ -s "$EXPECTED_JS" ] && [ -s "$EXPECTED_EXTRAS_JS" ] &&
    grep -q '^export function initExtras(' "$EXPECTED_JS" &&
    grep -q '^export const ENGINE_BINARY_URL = null;' "$EXPECTED_JS" &&
    node --input-type=module - <<'JS'
let wasmRuntimeAssets;
try {
  ({ wasmRuntimeAssets } = await import('./scripts/lib/wasm-runtime-assets.mjs'));
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  console.error('Cannot validate the on-disk WASM runtime. Run pnpm install to install the runtime validator dependencies.');
  process.exit(2);
}
try {
  wasmRuntimeAssets('packages/wasm/pkg');
  wasmRuntimeAssets('packages/wasm/pkg-extras', { stem: 'ifc-lite-extras' });
} catch (error) {
  console.error(`Incomplete WASM runtime: ${error.message}`);
  process.exitCode = 1;
}
JS
}

requires_fresh_build() {
  [ "${IFC_LITE_REQUIRE_FRESH_WASM:-}" = "1" ] ||
    [ "${BUILD_CORE:-}" = "1" ] ||
    [ "${BUILD_THREADED:-}" = "1" ] ||
    [ "${BUILD_RETAINED:-}" = "1" ] ||
    [ "${SKIP_WASM_PAYLOADS:-}" = "1" ] ||
    [ "${DEBUG_GEOMETRY:-}" = "1" ]
}

# Local builds can reuse a complete pair through toolchain or build failures.
# CI and release builds must produce fresh outputs.
build_failed() {
  if [ -z "${CI:-}" ] && ! requires_fresh_build && has_stitched_runtime; then
    echo "⚠️  $1 failed — using the previous WASM runtime at $EXPECTED_WASM."
    echo "   Re-run the build or fetch compatible prebuilt artifacts with: pnpm build:wasm:fetch --force"
    exit 0
  fi
  echo "❌ $1 failed."
  if [ -z "${CI:-}" ]; then
    echo "   Fetch a complete prebuilt runtime with: pnpm build:wasm:fetch --force"
  fi
  exit 1
}

WASM_PACK="wasm-pack"
if ! command -v wasm-pack &> /dev/null; then
  CARGO_BIN="$HOME/.cargo/bin/wasm-pack"
  # `-x` (executable) not `-f` (exists): a non-exec leftover at this path
  # would otherwise pass the guard and then fail on invocation
  # (CodeRabbit #657).
  if [ -x "$CARGO_BIN" ]; then
    WASM_PACK="$CARGO_BIN"
    echo "   Using wasm-pack from cargo bin: $WASM_PACK"
  else
    if requires_fresh_build; then
      echo "❌ wasm-pack not found. This build requires fresh WASM output."
      exit 1
    fi
    # No wasm-pack. Don't hard-fail the turbo `^build` graph that `typecheck`
    # depends on: succeed when a previously built runtime OR the committed type
    # surface is already on disk. Type-checking works either way; running or
    # bundling the app still needs the real runtime (the viewer's vite build
    # demands the .js/.wasm), so this can't silently mask a missing runtime.
    if has_stitched_runtime; then
      echo "⚠️  wasm-pack not found — using the wasm runtime already on disk at $EXPECTED_WASM"
      echo "   (To rebuild from Rust sources, install Rust + wasm-pack:"
      echo "    https://rustwasm.github.io/wasm-pack/installer/)"
      exit 0
    elif [ "$?" -eq 2 ]; then
      exit 1
    fi
    if [ -e "$EXPECTED_JS" ] || [ -e "$EXPECTED_WASM" ] || [ -e "$EXPECTED_EXTRAS_JS" ] || [ -e "$EXPECTED_EXTRAS_WASM" ]; then
      echo "❌ wasm-pack not found and the on-disk WASM runtime is incomplete."
      echo "   Fetch a complete prebuilt runtime with: pnpm build:wasm:fetch --force"
      exit 1
    fi
    if [ -f "$EXPECTED_DTS" ]; then
      echo "⚠️  wasm-pack not found — committed types at $EXPECTED_DTS are present,"
      echo "   so type-checking works, but the wasm runtime is NOT built. The app"
      echo "   won't run or bundle until you install Rust + wasm-pack and rebuild:"
      echo "     https://rustwasm.github.io/wasm-pack/installer/"
      exit 0
    fi
    echo "❌ Error: wasm-pack not found in PATH or ~/.cargo/bin/ and no pre-built artifact at $EXPECTED_WASM"
    echo "   Install with: cargo install wasm-pack"
    exit 1
  fi
fi

# Custom `--profile wasm-core` requires wasm-pack >= 0.14.0 (0.14 added `--profile`).
WASM_PACK_VER="$("$WASM_PACK" --version 2>/dev/null | awk '{print $2}' || true)"
if [ -n "$WASM_PACK_VER" ]; then
  WASM_PACK_MAJOR="${WASM_PACK_VER%%.*}"
  WASM_PACK_REST="${WASM_PACK_VER#*.}"
  WASM_PACK_MINOR="${WASM_PACK_REST%%.*}"
  case "$WASM_PACK_MAJOR:$WASM_PACK_MINOR" in
    [0-9]*:[0-9]*)
      if [ "$WASM_PACK_MAJOR" -eq 0 ] && [ "$WASM_PACK_MINOR" -lt 14 ]; then
        echo "❌ Error: wasm-pack $WASM_PACK_VER is too old; --profile wasm-core requires wasm-pack >= 0.14.0."
        echo "   Upgrade with: cargo install wasm-pack --locked (see docs/contributing/setup.md)"
        exit 1
      fi
      ;;
  esac
fi

build_retained_bundle() {
  local retained_out="../../packages/wasm/pkg-retained"
  local retained_rel="packages/wasm/pkg-retained"
  local retained_features="retained-browser"
  if [ "${DEBUG_GEOMETRY:-}" = "1" ]; then retained_features="$retained_features,debug_geometry"; fi
  # Clear any previous retained runtime outputs before compiling so a failed
  # or incomplete build can never leave stale pkg-retained binaries on disk.
  rm -f "$retained_rel/ifc-lite_bg.wasm" "$retained_rel/ifc-lite.js" "$retained_rel/ifc-lite_bg.wasm.d.ts"
  echo ""
  echo "🧱 Building retained browser bundle → $retained_out (--features $retained_features)"
  rustup run nightly-2025-11-15 "$WASM_PACK" build rust/wasm-bindings \
    --target web \
    --out-dir "$retained_out" \
    --out-name ifc-lite \
    --release \
    --features "$retained_features"
  # wasm-pack overwrites .gitignore; retain the tracked declaration baseline.
  printf '%s\n' '*' '# The committed declarations are the drift baseline CI diffs against.' \
    '!.gitignore' '!ifc-lite.d.ts' > "$retained_rel/.gitignore"
  printf '\n' > "$retained_rel/.npmignore"
  cp LICENSE "$retained_rel/IFC_LITE_LICENSE.txt"
  cp licenses/retained/THIRD_PARTY_NOTICES.txt "$retained_rel/THIRD_PARTY_NOTICES.txt"
  local retained_dts="$retained_rel/ifc-lite.d.ts"
  if [ -f "$retained_dts" ]; then
    grep -v '__wasm_bindgen_func_elem_' "$retained_dts" > "$retained_dts.tmp" && mv "$retained_dts.tmp" "$retained_dts"
  fi
  if [ ! -f "$retained_dts" ] || ! grep -q 'class RetainedBrowserExecutor' "$retained_dts"; then
    rm -f "$retained_rel/ifc-lite_bg.wasm" "$retained_rel/ifc-lite.js" "$retained_rel/ifc-lite_bg.wasm.d.ts"
    echo "🧱 ❌ retained bundle lacks RetainedBrowserExecutor — feature not applied; refusing to ship"
    exit 1
  fi
  ls -lh "$retained_rel/ifc-lite_bg.wasm" | awk '{print "   Retained WASM: " $5 " (no budget — not the default bundle)"}'
}

# Check if debug_geometry feature should be enabled
SHARED_FEATURES="console_error_panic_hook"
if [ "${DEBUG_GEOMETRY:-}" = "1" ]; then
  SHARED_FEATURES="$SHARED_FEATURES,debug_geometry"
  echo "🔍 Building with debug_geometry feature enabled"
fi

# Keep live glue and its matching binary until both builds and stitching finish.
# The staging directory lives beside the installed outputs for same-filesystem renames.
mkdir -p packages/wasm
STAGING_DIR=$(mktemp -d 'packages/wasm/.wasm-build.XXXXXX')
cleanup_staging() {
  if [ -e "$STAGING_DIR/previous-pkg" ] || [ -e "$STAGING_DIR/previous-pkg-extras" ]; then
    echo "⚠️  Kept previous WASM runtime in $STAGING_DIR after a publication failure." >&2
  else
    rm -rf -- "$STAGING_DIR"
  fi
}
trap cleanup_staging EXIT
PKG_REL="$STAGING_DIR/pkg"
EXTRAS_REL="$STAGING_DIR/pkg-extras"
OUT_DIR="../../$PKG_REL"
EXTRAS_OUT="../../$EXTRAS_REL"
echo "🟢 Building single-thread core bundle → $OUT_DIR"

# Scoped `[profile.wasm-core]` and `[profile.wasm-extras]` live in workspace
# `Cargo.toml`: core keeps our own engine crates (`ifc-lite-*`) and exact-CSG
# deps at `-O3` with full Fat LTO and size-optimized cold crates, extras
# uses `-Oz` globally, and both keep `panic = "abort"` (`#1196/#2527`
# panic-location telemetry intact) plus default std sort algorithms (avoiding
# `optimize_for_size` heapsort divergence). Native builds keep their existing profiles.
# RUSTFLAGS fully replaces .cargo/config.toml's [target.wasm32-unknown-unknown]
# rustflags, so repeat the base wasm32 flags (max-memory, stack-size, simd128)
# alongside `--cfg wasm_core_opt_size`.
if ! CARGO_PROFILE_WASM_CORE_TRIM_PATHS="all" \
  RUSTFLAGS="-C link-arg=--max-memory=4294967296 -C link-arg=-zstack-size=8388608 -C target-feature=+simd128 ${RUSTFLAGS:+$RUSTFLAGS }--cfg wasm_core_opt_size" \
  rustup run nightly-2025-11-15 "$WASM_PACK" build rust/wasm-bindings \
  --target web \
  --out-dir "$OUT_DIR" \
  --out-name ifc-lite \
  --profile wasm-core \
  --no-opt \
  --no-default-features \
  --features "core,$SHARED_FEATURES"
then
  build_failed "Core WASM build"
fi

echo ""
echo "🧩 Building lazy extras bundle → $EXTRAS_OUT (--features extras)"
if ! CARGO_PROFILE_WASM_EXTRAS_TRIM_PATHS="all" \
  rustup run nightly-2025-11-15 "$WASM_PACK" build rust/wasm-bindings \
  --target web \
  --out-dir "$EXTRAS_OUT" \
  --out-name ifc-lite-extras \
  --profile wasm-extras \
  --no-opt \
  --no-default-features \
  --features "extras,$SHARED_FEATURES"
then
  build_failed "Extras WASM build"
fi

# wasm-pack's pkg/.gitignore contains `*`. An explicit npm ignore file keeps
# generated snippet directories publishable; packages/wasm/package.json's files
# list remains the authoritative package allowlist. Keep this generated.
printf '\n' > "$PKG_REL/.npmignore"
printf '\n' > "$EXTRAS_REL/.npmignore"
# Keep the checkout's tracked ignore file when publishing the staged core directory.
if [ -f packages/wasm/pkg/.gitignore ]; then
  cp -p packages/wasm/pkg/.gitignore "$PKG_REL/.gitignore"
fi

# NOTE: wasm-opt is disabled (`--no-opt` on custom `--profile wasm-core`
# because `[package.metadata.wasm-pack.profile.release]` only binds `--release`).
# The bundle is single-threaded (SIMD128 only, no atomics/shared-memory), and
# LLVM's Fat LTO + `strip = true` already provides the optimization we want.
# wasm-opt also has a history of miscompiling the wasm-bindgen closure/async
# machinery (RuntimeError: unreachable in production), so it stays off.
echo "ℹ️  wasm-opt disabled — using LLVM only"

# Strip wasm-bindgen's internal trampoline indices from the committed type
# surface (#952). The `__wasm_bindgen_func_elem_<N>` members of `InitOutput`
# are internal closure indices that wasm-bindgen renumbers per platform for the
# same source (e.g. 709 on linux CI vs 714 on macOS) — nothing outside
# packages/wasm/pkg/ ever references them. Removing them makes pkg/ifc-lite.d.ts
# platform-independent so the CI "types in sync" gate can do an exact diff. The
# runtime .js still carries them; only the .d.ts type omits them.
DTS_PATH="$PKG_REL/ifc-lite.d.ts"
EXTRAS_DTS_PATH="$EXTRAS_REL/ifc-lite-extras.d.ts"
if [ -f "$DTS_PATH" ]; then
  grep -v '__wasm_bindgen_func_elem_' "$DTS_PATH" > "$DTS_PATH.tmp" && mv "$DTS_PATH.tmp" "$DTS_PATH"
  echo "🧹 stripped internal __wasm_bindgen_func_elem_* indices from $DTS_PATH"
fi
if [ -f "$EXTRAS_DTS_PATH" ]; then
  grep -v '__wasm_bindgen_func_elem_' "$EXTRAS_DTS_PATH" > "$EXTRAS_DTS_PATH.tmp" && mv "$EXTRAS_DTS_PATH.tmp" "$EXTRAS_DTS_PATH"
  echo "🧹 stripped internal __wasm_bindgen_func_elem_* indices from $EXTRAS_DTS_PATH"
fi

# Stitch the lazy `@ifc-lite/wasm/extras` bridge into `pkg/ifc-lite.{js,d.ts}`
# so `@ifc-lite/wasm` keeps its complete API surface while browsers never load
# `pkg-extras/ifc-lite-extras_bg.wasm` until `initExtras()` is called.
if ! node scripts/lib/stitch-wasm-extras.mjs "$PKG_REL" "$EXTRAS_REL"; then
  build_failed "WASM runtime stitching"
fi

# Generic code compiled for several types ends up as identical functions, and
# wasm-ld cannot fold them. Keep one copy of each in the engine and drop
# wasm-bindgen's debug names; function table slots stay as they are. This is not
# wasm-opt: no instruction is rewritten. Only this engine gets the step, because
# it is the download every page load pays for and the one the size limit
# covers; pkg-extras, pkg-core, pkg-retained and pkg-threaded keep their copies.
if ! env -u CARGO_UNSTABLE_BUILD_STD -u CARGO_UNSTABLE_TRIM_PATHS -u CARGO_PROFILE_RELEASE_TRIM_PATHS \
  rustup run nightly-2025-11-15 cargo run --locked --release -p ifc-lite-wasm-shrink -- \
    "$PKG_REL/ifc-lite_bg.wasm" "$PKG_REL/ifc-lite_bg.wasm"
then
  build_failed "Shrinking the engine WASM"
fi

# Engine-binary marker. `@ifc-lite/geometry` compiles the engine binary once
# and hands the compiled module to every glue instance (wasm-shared-module.ts).
# It must compile the binary THIS glue was generated for: a consumer that
# aliases `@ifc-lite/wasm` to the geometry-core bundle (`@ifc-lite/wasm/core`,
# below) gets that bundle's glue, whose import object does not link against the
# full binary. The full bundle names no binary (null: geometry keeps its
# default `pkg/ifc-lite_bg.wasm` resolution); the core bundle names its own.
# Appended to both the runtime and the committed .d.ts, so the sync gate and
# `fetch-prebuilt-wasm.mjs`'s export-parity check see the same surface.
append_engine_binary_marker() {
  local dir="$1" value="$2"
  printf '\n// ifc-lite engine-binary marker (scripts/build-wasm.sh)\nexport const ENGINE_BINARY_URL = %s;\n' "$value" >> "$dir/ifc-lite.js"
  printf '\n/** The binary this glue was generated for when it is not the default `pkg/ifc-lite_bg.wasm` (the geometry-core bundle); `null` for the full engine. */\nexport const ENGINE_BINARY_URL: URL | null;\n' >> "$dir/ifc-lite.d.ts"
}
append_engine_binary_marker "$PKG_REL" "null"

# Roll back a failed rename of either directory, keeping any backups that
# could not be restored so the previous runtime can still be recovered.
node --input-type=module - "$STAGING_DIR" <<'JS'
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const staging = process.argv[2];
const moves = [];
function move(from, to) {
  renameSync(from, to);
  moves.push([to, from]);
}
try {
  for (const bundle of ['pkg', 'pkg-extras']) {
    const destination = join('packages/wasm', bundle);
    if (existsSync(destination)) move(destination, join(staging, `previous-${bundle}`));
    move(join(staging, bundle), destination);
  }
} catch (error) {
  const failures = [error];
  for (const [from, to] of moves.reverse()) {
    try { renameSync(from, to); }
    catch (rollbackError) { failures.push(rollbackError); }
  }
  throw new AggregateError(failures, 'Could not install the WASM runtime pair');
}
JS
rm -rf -- "$STAGING_DIR"
trap - EXIT
PKG_REL="packages/wasm/pkg"
EXTRAS_REL="packages/wasm/pkg-extras"

# Show bundle size
echo ""
echo "📊 Bundle size:"
# OUT_DIR is relative to rust/wasm-bindings/ from wasm-pack's perspective;
# resolve from repo root for the size check.
SIZE_PATH="$PKG_REL/ifc-lite_bg.wasm"
ls -lh "$SIZE_PATH" | awk '{print "   Core WASM:   " $5}'
ls -lh "$EXTRAS_REL/ifc-lite-extras_bg.wasm" | awk '{print "   Extras WASM: " $5}'

WASM_SIZE=$(wc -c < "$SIZE_PATH")
# Single-thread bundle budget: 1100 KB. This slim bundle is what every
# consumer loads; keep it tight.
TARGET_SIZE=$((1100 * 1024))
TARGET_LABEL="1100 KB (single-thread)"

if [ $WASM_SIZE -lt $TARGET_SIZE ]; then
  echo "   ✅ Under $TARGET_LABEL target!"
else
  echo "   ⚠️  Over $TARGET_LABEL target ($(($WASM_SIZE / 1024))KB)"
fi

# --- Geometry-core bundle (`@ifc-lite/wasm/core`) ---------------------------
# Off for ordinary builds (a second LTO link of the engine); the release
# workflow sets BUILD_CORE=1 so the published package carries it. The same
# crate built with `--no-default-features`: IFC parsing, mesh streaming,
# styles and the 2D helpers stay; the exporters, LandXML, clash, point-cloud
# scan operations and PDF underlays (the `full` feature in
# rust/wasm-bindings/Cargo.toml) are left out. Bundler consumers that only
# mesh IFC alias `@ifc-lite/wasm` to `@ifc-lite/wasm/core`
# (docs/guide/geometry-core.md).
if [ "${BUILD_CORE:-}" = "1" ]; then
  CORE_OUT="../../packages/wasm/pkg-core"
  CORE_ONLY_FEATURES="core,tools,appearance,console_error_panic_hook"
  if [ "${DEBUG_GEOMETRY:-}" = "1" ]; then CORE_ONLY_FEATURES="$CORE_ONLY_FEATURES,debug_geometry"; fi
  echo ""
  echo "🪶 Building geometry-core bundle → $CORE_OUT (--no-default-features --features $CORE_ONLY_FEATURES)"
  CARGO_PROFILE_WASM_CORE_TRIM_PATHS="all" \
  rustup run nightly-2025-11-15 "$WASM_PACK" build rust/wasm-bindings \
    --target web \
    --out-dir "$CORE_OUT" \
    --out-name ifc-lite \
    --profile wasm-core \
    --no-opt \
    --no-default-features \
    --features "$CORE_ONLY_FEATURES"
  CORE_REL="$(echo "$CORE_OUT" | sed 's|^../../||')"
  printf '\n' > "$CORE_REL/.npmignore"
  CORE_DTS="$CORE_REL/ifc-lite.d.ts"
  grep -v '__wasm_bindgen_func_elem_' "$CORE_DTS" > "$CORE_DTS.tmp" && mv "$CORE_DTS.tmp" "$CORE_DTS"
  # The glue's own default binary, the URL the same glue resolves in its init.
  append_engine_binary_marker "$CORE_REL" "new URL('ifc-lite_bg.wasm', import.meta.url)"
  if grep -qE '\b(exportGlb|parseLandXmlTinBytes|segmentScanPoints|preparePdfVectorPage)\(' "$CORE_DTS"; then
    echo "🪶 ❌ geometry-core bundle still exposes export/LandXML/clash APIs — features not applied; refusing to ship"
    exit 1
  fi
  ls -lh "$CORE_REL/ifc-lite_bg.wasm" | awk '{print "   Core WASM: " $5}'
fi

# --- Optional second bundle: threaded (atomics + shared memory) -------------
# Off by default. Enable with `BUILD_THREADED=1 ./scripts/build-wasm.sh`.
# This is a SEPARATE bundle selected at runtime via wasm-feature-detect +
# crossOriginIsolated (Safari lacks credentialless threads → it loads the
# single-thread bundle above). See docs/architecture/csg-threading-design.md.
if [ "${BUILD_THREADED:-}" = "1" ]; then
  THREADED_OUT="../../packages/wasm/pkg-threaded"
  echo ""
  echo "🧵 Building threaded bundle → $THREADED_OUT (atomics/shared-memory + wasm-bindgen-rayon)"

  # The exact flag set validated on spike/path-b-respike (8fcaff96). RUSTFLAGS
  # fully replaces .cargo/config.toml's target rustflags, so the base flags
  # (max-memory, stack-size, simd128) are repeated here. build-std is set via
  # the `CARGO_UNSTABLE_BUILD_STD` env var above (NOT `.cargo/config.toml`'s
  # `[unstable]` table — that was deliberately moved out of this file; see the
  # comment near the top of this script and in `.cargo/config.toml`) and
  # rebuilds std WITH atomics for this threaded build.
  # NOTE for whoever bumps rust-toolchain.toml: since wasm-bindgen 0.2.122, threaded
  # builds on nightlies dated 2026-05-06 or later ALSO need
  # `-C link-arg=--export=__heap_base`. The pinned nightly-2025-11-15 predates that,
  # so it is deliberately absent here; add it with the nightly bump or the threaded
  # bundle breaks at link time.
  RUSTFLAGS="-C link-arg=--max-memory=4294967296 -C link-arg=-zstack-size=8388608 -C target-feature=+simd128,+atomics,+bulk-memory,+mutable-globals -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align -C link-arg=--export=__tls_base" \
  rustup run nightly-2025-11-15 "$WASM_PACK" build rust/wasm-bindings \
    --target web \
    --out-dir "$THREADED_OUT" \
    --out-name ifc-lite \
    --release \
    -- --features threads

  # Patch wasm-bindgen-rayon's worker bootstrap: it does `import('../../..')`
  # (the package DIRECTORY), which only resolves under a bundler. Vite resolves
  # it, but on a raw static server the helper worker dies silently and
  # initThreadPool hangs forever. Point at the explicit module file so the
  # bundle also works unbundled. (Harmless under Vite.)
  THREADED_REL="$(echo "$THREADED_OUT" | sed 's|^../../||')"
  WH="$(ls "$THREADED_REL"/snippets/wasm-bindgen-rayon-*/src/workerHelpers.js 2>/dev/null || true)"
  if [ -n "$WH" ] && [ -f "$WH" ]; then
    perl -0pi -e "s#await import\('\.\./\.\./\.\.'\)#await import('../../../ifc-lite.js')#" "$WH"
    echo "🧵 patched wasm-bindgen-rayon directory import in $WH"
  else
    echo "⚠️  threaded build: workerHelpers.js not found to patch (check $THREADED_REL/snippets)"
  fi

  # Strip platform-variant trampoline indices from the threaded .d.ts too.
  THREADED_DTS="$THREADED_REL/ifc-lite.d.ts"
  if [ -f "$THREADED_DTS" ]; then
    grep -v '__wasm_bindgen_func_elem_' "$THREADED_DTS" > "$THREADED_DTS.tmp" && mv "$THREADED_DTS.tmp" "$THREADED_DTS"
  fi

  # Verify it really imports shared memory (the litmus test).
  THREADED_WASM="$THREADED_REL/ifc-lite_bg.wasm"
  if command -v wasm-objdump >/dev/null 2>&1; then
    if wasm-objdump -j Import -x "$THREADED_WASM" 2>/dev/null | grep -qi 'memory.*shared'; then
      echo "🧵 ✅ threaded bundle imports shared memory"
    else
      echo "🧵 ❌ threaded bundle does NOT import shared memory — build flags wrong"
      echo "   Refusing to ship a non-functional threaded bundle."
      exit 1
    fi
  fi
  ls -lh "$THREADED_WASM" | awk '{print "   Threaded WASM: " $5 " (no budget — not the default bundle)"}'
fi

# --- Optional bundle: retained browser executor ------------------------------
# Off by default. Enable with `BUILD_RETAINED=1 ./scripts/build-wasm.sh`.
# The same single-thread engine plus the opt-in `retained-browser` feature
# (#7955): `IfcAPI.retainedSources` and `RetainedBrowserExecutor`, which drives
# the separately deployed SMLib bundle at /smlib/. It is loaded only by
# `@ifc-lite/wasm/retained` (`loadRetainedEngine`); the default `pkg` bundle
# above never contains it, so ordinary loads pay nothing for it.
if [ "${BUILD_RETAINED:-}" = "1" ]; then
  build_retained_bundle
fi

if [ "${SKIP_WASM_PAYLOADS:-}" = "1" ]; then
  echo "✨ Build complete! (independent payloads skipped via SKIP_WASM_PAYLOADS=1)"
  exit 0
fi

echo ""
# Independent payloads beside the engine, loaded explicitly by their own
# package exports so they leave the default geometry download unchanged.
build_payload() { # <label> <crate dir> <package dir> <out name> [cargo options...]
  local label="$1" crate="$2" dir="$3" name="$4"
  shift 4
  echo "Building independent $label engine"
  rustup run nightly-2025-11-15 "$WASM_PACK" build "$crate" \
    --target web \
    --out-dir "../../packages/wasm/$dir" \
    --out-name "$name" \
    --release "$@"
  printf '\n' > "packages/wasm/$dir/.npmignore"
  local dts="packages/wasm/$dir/$name.d.ts"
  grep -v '__wasm_bindgen_func_elem_' "$dts" > "$dts.tmp" && mv "$dts.tmp" "$dts"
}
# @ifc-lite/wasm/ifcx-param: definition slice evaluation and baking in a worker.
build_payload "IFCX parameter slice" rust/wasm-bindings pkg-ifcx-param ifc-lite-ifcx-param \
  --no-opt -- --no-default-features --features ifcx-param-slice --example ifcx-param-slice
# @ifc-lite/wasm/diff: comparison features (#8042).
build_payload diff rust/diff-wasm pkg-diff ifc-lite-diff
# @ifc-lite/wasm/rhino: the .3dm scene builder, fetched only when a .3dm export runs.
build_payload "Rhino scene" rust/rhino-wasm pkg-rhino ifc-lite-rhino
# @ifc-lite/wasm/geoparquet: the GeoParquet footprint writer (Arrow + Parquet),
# fetched only when a GeoParquet export runs.
build_payload GeoParquet rust/geoparquet-wasm pkg-geoparquet ifc-lite-geoparquet
# Render loads the optical style lookup only when the user starts tracing.
build_payload "Render optics" rust/render-optics-wasm pkg-render-optics ifc-lite-render-optics
build_payload "Solar analysis" rust/solar pkg-solar ifc-lite-solar
# @ifc-lite/wasm/semantic: bounded, fuel-metered Oxigraph RDF/SPARQL runtime for
# extension rule evaluation, fetched only when an extension with semantic.evaluate runs.
build_payload semantic rust/semantic-wasm pkg-semantic ifc-lite-semantic
# Ensure every initSync/__wbg_init call instantiates a fresh Wasm instance and linear
# memory rather than returning a cached instance (prevents cross-run memory retention or
# stale state after a fuel-exhaustion trap in direct Node/in-realm callers).
SEMANTIC_JS="packages/wasm/pkg-semantic/ifc-lite-semantic.js"
if ! grep -q 'if (wasm !== undefined) return wasm;' "$SEMANTIC_JS"; then
  echo "❌ Expected wasm-bindgen init guard in $SEMANTIC_JS"
  exit 1
fi
sed -i.bak 's/if (wasm !== undefined) return wasm;//g' "$SEMANTIC_JS"
if ! grep -qF '__wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });' "$SEMANTIC_JS"; then
  echo "❌ Expected wasm-bindgen init promise cleanup in $SEMANTIC_JS"
  exit 1
fi
sed -i.bak 's/__wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });/__wbg_init_promise.then(() => { __wbg_init_promise = undefined; }, () => { __wbg_init_promise = undefined; });/g' "$SEMANTIC_JS"
rm -f "$SEMANTIC_JS.bak"
echo "Metering semantic WebAssembly binary (fuel + bulk ops + 32 MiB linear memory cap)"
env -u CARGO_UNSTABLE_BUILD_STD -u CARGO_UNSTABLE_TRIM_PATHS -u CARGO_PROFILE_RELEASE_TRIM_PATHS \
  rustup run nightly-2025-11-15 cargo run --locked --release -p ifc-lite-semantic-wasm --features meter-cli --bin meter-semantic-wasm -- \
    packages/wasm/pkg-semantic/ifc-lite-semantic_bg.wasm \
    packages/wasm/pkg-semantic/ifc-lite-semantic_bg.wasm \
    --max-memory-pages 512 --default-fuel 1000000000

echo "✨ Build complete!"
