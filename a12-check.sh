#!/usr/bin/env bash
# a12-check.sh NAME: the Rust checks of one geometry change, with the commands of test.yml. Not for merging.
set -uo pipefail; bad=0; T0=$SECONDS; L=$(mktemp -d); trap 'rm -rf "$L" "$PWD/target-a12"' EXIT
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
export CARGO_TARGET_DIR=$PWD/target-a12 CARGO_BUILD_JOBS=6 RUST_TEST_THREADS=6 IFC_LITE_REQUIRE_FIXTURES=1; mkdir -p target
say(){ echo "RESULT $*" | cut -c1-260; }
say "$1 parent $(git rev-parse HEAD~1) rust tree $(git rev-parse HEAD:rust) on $(nproc) cores"
[ -z "$(git status --porcelain -uno)" ] || { say "STOP changed files"; exit 9; }
[ ! -x "$HOME/build-workers/ifc-models" ] || "$HOME/build-workers/ifc-models" "$PWD" 2>&1 | tail -2
node scripts/fixtures/fetch-fixtures.mjs --check > "$L/f" 2>&1 || { node scripts/fixtures/fetch-fixtures.mjs > "$L/f" 2>&1; node scripts/fixtures/fetch-fixtures.mjs --check > "$L/f" 2>&1; } || { say "STOP models missing"; tail -5 "$L/f"; exit 9; }
say "models complete"
sums(){ awk '/^test result:/{p+=$4;f+=$6;i+=$8} END{print "passed=" p+0 " failed=" f+0 " ignored=" i+0}' "$1"; }
go(){ local n=$1 l=$L/log t=$SECONDS rc; shift; nice -n 10 timeout -k 30 5400 "$@" > "$l" 2>&1; rc=$?; say "$n exit=$rc $(sums "$l") $((SECONDS-t)) s"
  [ $rc = 0 ] || { bad=1; { grep -aE '^test .*FAILED$' "$l" | sort -u; grep -aE '^error|panicked at' -A6 "$l"; } | cut -c1-260 | head -60 | sed 's/^/  RED /'; }
  grep -aE '^test .*(issue_14444_a_mitred_wall_stays_closed|segmented_roof_walls_openings_are_cut_with_their_reveals_14533)' "$l" | sed 's/^/  NAMED /'; }
go "clippy workspace" cargo clippy --locked --workspace --all-targets -- -D warnings
go "geometry and processing" cargo test --locked -p ifc-lite-geometry -p ifc-lite-processing --no-fail-fast
C=(--locked -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance)
go census cargo test "${C[@]}" -- --nocapture
f=target/watertightness_census.run.tsv; g=rust/geometry/tests/manifests/watertightness_census.tsv
if [ -f $f ]; then say "census rows: $(grep -vc '^#' $f) now, $(grep -vc '^#' $g) reviewed; differing:"; diff <(grep -v '^#' $g | sort) <(grep -v '^#' $f | sort) | grep '^[<>]' | cut -c1-220 | head -80 | sed 's/^/  ROW /'; else say "NO census rows file"; bad=1; fi
IFC_LITE_PRISM_CUT=0 go "census, prism route off" cargo test "${C[@]}" -- --exact --nocapture issue_129_mixed_bool2d_residual_preserves_established_topology
grep -aq 'test result: ok. 1 passed' "$L/log" || { say "prism off: the one test did not pass"; bad=1; }
for F in csg_manifold_gate csg_topology_gate csg_manifold_gate,csg_topology_gate; do
  go "[$F] clippy" cargo clippy --locked -p ifc-lite-geometry --features $F --all-targets -- -D warnings; go "[$F] geometry" cargo test --locked -p ifc-lite-geometry --features $F --no-fail-fast; done
for F in csg_manifold_gate csg_topology_gate csg_manifold_gate,csg_topology_gate; do [ -f rust/processing/tests/issue_14444_mitred_wall.rs ] || break
  go "[$F] mitred wall" cargo test --locked -p ifc-lite-processing --features "ifc-lite-geometry/${F//,/,ifc-lite-geometry/}" --test issue_14444_mitred_wall; done
say "DONE exit $bad in $((SECONDS-T0)) s"; exit $bad
