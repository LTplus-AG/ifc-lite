#!/bin/bash
set -euo pipefail
MAIN_SHA=${1:-4ac5bb01bda6775d398ff47dfcc04359cc479e68}
BASE_SHA=${2:-3d8214beb0e1a4e120f8a3a84999927208d9054a}
HEAD_SHA=${3:-0cf07990adef69a044ca926e7f4dfbbaefd0ac6b}
CEILING=5354646

# Install pinned wasm-pack v0.15.0 matching .github/actions/setup-wasm-build/action.yml
WASM_PACK_VERSION="v0.15.0"
case "$(uname -m)" in
  x86_64|amd64) arch=x86_64; sha256="c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a" ;;
  aarch64|arm64) arch=aarch64; sha256="e17ef0806381c3a0acb9c9ddad643a49facaa5a2ecf657a421d4d8f3357a24b7" ;;
  *) echo "RESULT STOP unsupported arch $(uname -m)"; exit 1 ;;
esac
WPDIR="$HOME/wasm-tools/bin"
mkdir -p "$WPDIR"
if [ ! -x "$WPDIR/wasm-pack" ]; then
  name="wasm-pack-${WASM_PACK_VERSION}-${arch}-unknown-linux-musl"
  url="https://github.com/wasm-bindgen/wasm-pack/releases/download/${WASM_PACK_VERSION}/${name}.tar.gz"
  curl --fail --silent --show-error --location --retry 5 --output "$HOME/wasm-tools/${name}.tar.gz" "$url"
  echo "${sha256}  $HOME/wasm-tools/${name}.tar.gz" | sha256sum --check --strict
  tar -xzf "$HOME/wasm-tools/${name}.tar.gz" -C "$WPDIR" --strip-components=1 "${name}/wasm-pack"
  rm -f "$HOME/wasm-tools/${name}.tar.gz"
fi
export PATH="$WPDIR:$PATH"
wasm-pack --version
rustup show

export CARGO_TARGET_DIR="$HOME/wasm-target"
export IFC_LITE_REQUIRE_FRESH_WASM=1

measure() {
  local label=$1 sha=$2
  git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch -q --deepen=10 origin 2>/dev/null || git fetch -q origin "$sha"
  git checkout -q -- packages/wasm/pkg/ifc-lite.d.ts packages/wasm/pkg-extras/ifc-lite-extras.d.ts 2>/dev/null || true
  git checkout -q --detach "$sha"
  bash scripts/build-wasm.sh > "$HOME/wasm-build-${label}.log" 2>&1 || { tail -40 "$HOME/wasm-build-${label}.log"; echo "RESULT STOP build-wasm failed for $label"; exit 1; }
  local sz
  sz=$(wc -c < packages/wasm/pkg/ifc-lite_bg.wasm)
  local ex
  ex=$(wc -c < packages/wasm/pkg-extras/ifc-lite-extras_bg.wasm)
  echo "$sz $ex"
}

read -r MAIN_SZ MAIN_EX < <(measure main "$MAIN_SHA")
read -r BASE_SZ BASE_EX < <(measure base "$BASE_SHA")
read -r HEAD_SZ HEAD_EX < <(measure head "$HEAD_SHA")

DTS_DIFF=$(git diff --stat -- packages/wasm/pkg/ifc-lite.d.ts | wc -l)
git checkout -q -- packages/wasm/pkg/ifc-lite.d.ts packages/wasm/pkg-extras/ifc-lite-extras.d.ts 2>/dev/null || true

D_MAIN=$((HEAD_SZ - MAIN_SZ))
D_BASE=$((HEAD_SZ - BASE_SZ))
HEADROOM=$((CEILING - HEAD_SZ))
VERDICT="PASS"
[ "$HEAD_SZ" -le "$CEILING" ] || VERDICT="FAIL_OVER_CEILING"

echo "=== N11 WASM SIZE SUMMARY ==="
echo "RESULT WASM_SIZE $VERDICT main=${MAIN_SZ} base_14476=${BASE_SZ} head_14621=${HEAD_SZ} delta_vs_main=${D_MAIN} delta_vs_base=${D_BASE} ceiling=${CEILING} headroom=${HEADROOM} dts_diff_lines=${DTS_DIFF}"
echo "RESULT WASM_EXTRAS main=${MAIN_EX} base_14476=${BASE_EX} head_14621=${HEAD_EX}"
[ "$VERDICT" = "PASS" ] && [ "$DTS_DIFF" -eq 0 ]
