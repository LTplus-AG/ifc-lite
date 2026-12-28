#!/bin/bash
# C3 job G2: rerun after repin, determinism, wasm.
RP=b7838e5f12f162d3d5ac76016444c0b30b468db1; C=5bc4463955401d6efe7610f6713313f40719965c
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 IFC_LITE_REQUIRE_FIXTURES=1
unset CI IFC_LITE_REPIN_GOLDEN
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$W/tools/bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; echo "HEAD ${1:0:8} fx=$? dirty=$(git status --porcelain | wc -l)"; }
t() { local n=$1; shift; "$@" >$W/$n.log 2>&1; local rc=$?
  echo "$n rc=$rc $(grep -aE '^test result' $W/$n.log | awk '{p+=$4; f+=$6; i+=$8} END{print p+0"/"f+0"/"i+0}')"
  [ $rc = 0 ] || grep -a -A2 -E 'panicked at|^error(\[|:)' $W/$n.log | grep -av '^note' | head -4 | cut -c1-120 | head -c 300; }
{
go $RP
t export cargo test -p ifc-lite-export --features parquet-bos --test export_golden
t rhino cargo test -p ifc-lite-export --test rhino_scene -- --exact rhino_scene_golden
t ffi cargo test -p ifc-lite-ffi ffi_parse_buffers_match_their_pins
t server cargo test -p ifc-lite-server route_golden_tests
git checkout -q -f --detach $C
t det-native cargo test -p ifc-lite-processing --test mesh_determinism
if rustup target add wasm32-unknown-unknown >$W/wt.log 2>&1 && { command -v wasm-pack >/dev/null || cargo install wasm-pack --locked --root $W/tools >$W/wp.log 2>&1; }; then
  for n in mesh_determinism wasm32_op_parity; do t wasm-$n wasm-pack test --node rust/wasm-bindings --test $n; done
else echo "wasm-pack NOT available: $(grep -ahE '^error' $W/wp.log $W/wt.log | head -2 | cut -c1-160)"; fi
} 2>&1
