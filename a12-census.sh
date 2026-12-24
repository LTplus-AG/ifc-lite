#!/usr/bin/env bash
# census.sh: the geometry census of one change, also with the prism route off. Not for merging.
set -uo pipefail; bad=0; T0=$SECONDS; L=$(mktemp -d); trap 'rm -rf "$L" "$PWD/target-a12"' EXIT
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
export CARGO_TARGET_DIR=$PWD/target-a12 CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=4 RAYON_NUM_THREADS=4 IFC_LITE_REQUIRE_FIXTURES=1; mkdir -p target
echo "RESULT parent $(git rev-parse HEAD~1) rust tree $(git rev-parse HEAD:rust)"
[ ! -x "$HOME/build-workers/ifc-models" ] || "$HOME/build-workers/ifc-models" "$PWD" 2>&1 | tail -2
node scripts/fixtures/fetch-fixtures.mjs --check > "$L/f" 2>&1 || { echo "RESULT STOP models missing"; tail -5 "$L/f"; exit 9; }
C=(--locked -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance)
go(){ local n=$1; shift; "$@" > "$L/log" 2>&1; local rc=$?; echo "RESULT $n exit=$rc $(grep -a '^test result' "$L/log" | tail -1) $SECONDS s"; [ $rc = 0 ] || { bad=1; grep -aE '^test .*FAILED$|^error|panicked at' -A4 "$L/log" | cut -c1-240 | head -50; }; }
f=target/watertightness_census.run.tsv; g=rust/geometry/tests/manifests/watertightness_census.tsv; rm -f "$f"
go census nice -n 10 cargo test "${C[@]}" -- --nocapture
if [ -f $f ]; then echo "RESULT rows $(grep -vc '^#' $f) now, $(grep -vc '^#' $g) reviewed; differing:"; diff <(grep -v '^#' $g | sort) <(grep -v '^#' $f | sort) | grep '^[<>]' | cut -c1-220 | head -80; else echo "RESULT NO census rows"; bad=1; fi
IFC_LITE_PRISM_CUT=0 go "prism route off" nice -n 10 cargo test "${C[@]}" -- --exact --nocapture issue_129_mixed_bool2d_residual_preserves_established_topology
grep -aq 'test result: ok. 1 passed' "$L/log" || bad=1
echo "RESULT DONE exit $bad in $SECONDS s"; exit $bad
