#!/bin/bash
# Checks for #14768 before its PR: red proof, pin groups with the Python ones, instruction count and engine size against main.
# Every line that counts starts with RESULT. Nothing is recorded again.
set -uo pipefail
NEW=1b9cd050af88f96052e783cac55f6490e14d72bb; MAIN=1732bc0d70d067d880424f8af034de0a79d18191
R=$(git rev-parse --show-toplevel); mkdir -p "$R/target"; W=$(mktemp -d "$R/target/r2.XXXX") || exit 9; trap 'rm -rf "$W"' EXIT; trap 'exit 143' TERM
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"; unset CARGO_TARGET_DIR RUSTFLAGS CI GITHUB_SHA IFC_LITE_PRISM_CUT VIRTUAL_ENV PYTHONPATH
for v in $(env | grep -oE '^[A-Z_]*(REPIN|BLESS|UPDATE)[A-Z_]*'); do unset "$v"; done
J=${CARGO_BUILD_JOBS:-4}; export CARGO_BUILD_JOBS=$J RAYON_NUM_THREADS=$J CARGO_INCREMENTAL=0 CARGO_TERM_COLOR=never TMPDIR=$W
git clone -q --shared --no-checkout "$R" "$W/s" && cd "$W/s" || exit 9
at() { git -c advice.detachedHead=false checkout -qf --detach "$1" && [ "$(git rev-parse HEAD)" = "$1" ] || { echo "RESULT SETUP no checkout of $1"; exit 9; }; }
bad=0; say() { echo "RESULT $*"; }
part() { echo "== $1, $((SECONDS/60)) min"; }
counts() { grep -a '^test result' "$1" | awk '{p+=$4;f+=$6;i+=$8}END{print p+0" passed, "f+0" failed, "i+0" ignored"}'; }
show() { grep -aE '^test .*FAILED|MOVED|has no pin' "$1" | sort -u | cut -c1-300 | head -60; grep -aE -A12 '^error(\[|: could)|panicked at' "$1" | cut -c1-300 | head -60; }
echo "START $NEW against $MAIN on $(hostname), $J CPUs, $(date +%T)"
at "$NEW"; ~/build-workers/ifc-models "$PWD" | tail -2 || say "SETUP models missing"
[ "$(git rev-parse "$NEW~3")" = "$MAIN" ] || say "NOTE $NEW is not three commits on $MAIN"

part "pins"
ptest() { # <label> <test that must have run, or -> <cargo test arguments>
  local l=$1 must=$2 c; shift 2; cargo test --locked --no-fail-fast "$@" > "$W/$l.log" 2>&1; c=$?
  [ "$must" = - ] || grep -qaE "^test .*$must \.\.\. ok" "$W/$l.log" || c="$c, $must DID NOT PASS"
  say "pins $l: exit $c, $(counts "$W/$l.log")"; [ "$c" = 0 ] || { bad=1; show "$W/$l.log"; }; }
(
export CARGO_TARGET_DIR=$W/t IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
ptest c-interface ffi_parse_buffers_match_their_pins_8341 -p ifc-lite-ffi ffi_parse_buffers_match_their_pins_8341
ptest server-routes route_bodies_match_their_pins -p ifc-lite-server route_bodies_match_their_pins
ptest exports - -p ifc-lite-export --features parquet-bos --test export_golden --test rhino_scene
ptest determinism mesh_output_matches_pinned_manifest -p ifc-lite-processing --test mesh_determinism --test symbolic_golden
ptest op-parity geometry_ops_match_the_pinned_native_output_on_every_target -p ifc-lite-geometry --test wasm32_op_parity
ptest batch-parity c4_0_native_browser_parity -p ifc-lite-wasm --lib c4_0_native_browser_parity
git status --porcelain --untracked-files=no | sed 's/^/RESULT file written by a test: /'

part "red proof"
F=rust/geometry/src/router/layers/slice.rs
red() { cargo test --locked -p ifc-lite-geometry --lib -- issue_14768 > "$W/$1.log" 2>&1; say "14768 $1: exit $?, $(counts "$W/$1.log")"; grep -aE '^test |panicked at|^  left|^ right|^error' "$W/$1.log" | cut -c1-220; }
red with-the-fix; grep -qaE '^test result: ok. [1-9]' "$W/with-the-fix.log" || bad=1
sed -i 's/let flipped = plane.reversed();/let flipped = Plane::new(plane.point, -plane.normal);/' $F
say "old turn of the plane put back: $(git diff --numstat -- $F)"; red with-the-old-turn-must-fail; grep -qaE '^test .*sloping_boundary.*FAILED' "$W/with-the-old-turn-must-fail.log" || { bad=1; say "14768 NO RED PROOF"; }; git checkout -q -- $F
exit $bad ) || bad=1; rm -rf "$W/t"

part "Python"
( uv venv -q --python 3.9 "$W/tool" && uv pip install -q --python "$W/tool/bin/python" maturin pytest==8.4.2 pytest-timeout ) > "$W/py.log" 2>&1 || { say "Python SETUP failed"; tail -8 "$W/py.log"; }
( cd rust/python && CARGO_TARGET_DIR=$W/tp CARGO_UNSTABLE_BUILD_STD=std,panic_abort "$W/tool/bin/maturin" build --release --locked --target x86_64-unknown-linux-gnu --compatibility linux -i "$W/tool/bin/python" --out "$W/dist" ) > "$W/wheel.log" 2>&1 || { bad=1; say "Python package DOES NOT BUILD"; tail -20 "$W/wheel.log" | cut -c1-300; }
if ls "$W"/dist/*.whl > /dev/null 2>&1; then
  uv pip install -q --python "$W/tool/bin/python" "$(ls "$W"/dist/*.whl)[3dm]" > "$W/inst.log" 2>&1 || { say "Python SETUP not installed"; tail -8 "$W/inst.log"; }
  IFC_LITE_REQUIRE_FIXTURES=1 "$W/tool/bin/python" -m pytest rust/python/tests -q -rs > "$W/pytest.log" 2>&1; c=$?
  say "Python pins and tests: exit $c, $(tail -1 "$W/pytest.log")"; grep -a '^SKIPPED' "$W/pytest.log" | cut -c1-250 | head
  IFC_LITE_REQUIRE_FIXTURES=1 "$W/tool/bin/python" -m pytest rust/python/tests/test_golden.py rust/python/tests/test_golden_entity_data.py -q > "$W/golden.log" 2>&1; say "Python golden files alone: exit $?, $(tail -1 "$W/golden.log")"
  [ $c = 0 ] || { bad=1; grep -aE '^(FAILED|ERROR) |^E ' "$W/pytest.log" | sort -u | cut -c1-300 | head -40; }
fi; rm -rf "$W/tp"

part "instruction count"
for x in main:$MAIN new:$NEW; do at "${x#*:}"
  node scripts/perf-ratchet/measure-native-instructions.mjs --set small --commit "${x#*:}" --out "$W/${x%%:*}.json" > "$W/i.log" 2>&1 || { bad=1; say "instructions ${x%%:*} NOT MEASURED"; tail -12 "$W/i.log" | cut -c1-240; }; done
[ -s "$W/main.json" ] && [ -s "$W/new.json" ] && { node - "$W/main.json" "$W/new.json" <<'N' || bad=1
const fs=require('fs'),[a,b]=process.argv.slice(2).map(f=>JSON.parse(fs.readFileSync(f)));
const v=(m,k)=>{const x=m.metrics.find(e=>e.id==='fzk-haus.'+k);if(!x)throw new Error('no '+k);return x.value;};
for(const k of['geometry','total']){const d=v(b,k)-v(a,k);console.log(`RESULT instructions ${k}: ${v(a,k)} -> ${v(b,k)}, ${d<0?'':'+'}${(d/1e6).toFixed(3)} million`);}
if(v(b,'geometry')-v(a,'geometry')>8e5){console.log('RESULT instructions ABOVE THE LIMIT of 0.8 million');process.exit(1);}
N
}; rm -rf target

part "engine size"
export PATH="$(dirname "$(find ~/.local/state/capabilities-*/tools ~/build-workers/toolchains -maxdepth 4 -name wasm-pack -type f -perm -u+x 2>/dev/null | head -1)"):$PATH"
echo "$(wasm-pack --version 2>&1)"; first=
for x in main:$MAIN new:$NEW; do at "${x#*:}"; git clean -qfdx packages/wasm; f=packages/wasm/pkg/ifc-lite_bg.wasm
  if CARGO_TARGET_DIR=$W/tw bash scripts/build-wasm.sh > "$W/w.log" 2>&1 && [ -s $f ]; then n=$(stat -c %s $f); say "engine ${x%%:*} $n bytes${first:+, $((n-first)) more than main}"; first=${first:-$n}
  else bad=1; say "engine ${x%%:*} NOT BUILT"; tail -20 "$W/w.log" | cut -c1-300; fi; done
echo "END exit $bad after $((SECONDS/60)) min"; exit $bad
