#!/bin/bash
set -uo pipefail
export CARGO_TERM_COLOR=never
export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export IFC_LITE_REQUIRE_FIXTURES=1

RES=$(mktemp)
r=0

run_t() {
  local label=$1; shift
  local log=$(mktemp)
  "$@" > "$log" 2>&1
  local c=$?
  cat "$log"
  local stats
  stats=$(awk '/^test result:/{p+=$4;f+=$6;i+=$8} END{print "passed=" (p+0) " failed=" (f+0) " ignored=" (i+0)}' "$log")
  echo "RESULT $label exit=$c $stats" >> "$RES"
  if [ "$c" -ne 0 ]; then
    r=1
    grep -aE '^test .*FAILED$' "$log" | sort -u | head -20 | sed "s/^/RESULT FAIL $label /" >> "$RES"
  fi
  rm -f "$log"
}

run_red() {
  local label=$1; shift
  local log=$(mktemp)
  "$@" > "$log" 2>&1
  local c=$?
  cat "$log"
  local stats
  stats=$(awk '/^test result:/{p+=$4;f+=$6;i+=$8} END{print "passed=" (p+0) " failed=" (f+0) " ignored=" (i+0)}' "$log")
  local failed_names
  failed_names=$(grep -aE '^test .*FAILED$' "$log" | awk '{print $2}' | sort -u | tr '\n' ',' | sed 's/,$//')
  echo "RESULT $label expected_fail exit=$c $stats failed_tests=${failed_names:-none}" >> "$RES"
  if [ "$c" -eq 0 ]; then
    r=1
    echo "RESULT FAIL $label unexpectedly passed without fix" >> "$RES"
  fi
  rm -f "$log"
}

# 1. Green checks on HEAD (54b06ecd07)
run_t unit-slabs cargo test --locked -p ifc-lite-geometry --lib the_slabs_of_a_wall
run_t unit-layered-wall cargo test --locked -p ifc-lite-geometry --lib layered_wall
run_t feat-csg-gates cargo test --locked -p ifc-lite-geometry --no-fail-fast --features csg_manifold_gate,csg_topology_gate
run_t feat-retained cargo test --locked -p ifc-lite-geometry --no-fail-fast --features retained-runtime

# 2. Red-without-fix proof: revert stages.rs to base (HEAD~1) and confirm both tests fail
git checkout HEAD~1 -- rust/geometry/src/router/layers/stages.rs
run_red red-vs-base cargo test --locked -p ifc-lite-geometry --lib the_slabs_of_a_wall
git checkout HEAD -- rust/geometry/src/router/layers/stages.rs

# 3. Red proof vs old reads_outward shortcut (cloud/n11-0cf07990) on quarter-reversed box
if git fetch -q origin cloud/n11-0cf07990; then
  git checkout FETCH_HEAD -- rust/geometry/src/router/layers.rs rust/geometry/src/router/layers/stages.rs rust/geometry/src/router/layers/winding.rs rust/geometry/src/router/layers/winding_tests.rs
  run_red red-vs-shortcut cargo test --locked -p ifc-lite-geometry --lib the_slabs_of_a_wall_with_quarter_reversed_faces_face_outward
  git checkout HEAD -- rust/geometry/src/router/layers.rs rust/geometry/src/router/layers/stages.rs
  rm -f rust/geometry/src/router/layers/winding.rs rust/geometry/src/router/layers/winding_tests.rs
fi

echo "=== N11 GATES + RED PROOF SUMMARY ==="
cat "$RES"
rm -f "$RES"
exit "$r"
