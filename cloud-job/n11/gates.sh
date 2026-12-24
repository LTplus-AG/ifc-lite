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

run_t unit-slabs cargo test --locked -p ifc-lite-geometry --lib the_slabs_of_a_wall
run_t unit-layered-wall cargo test --locked -p ifc-lite-geometry --lib layered_wall
run_t unit-winding cargo test --locked -p ifc-lite-geometry --lib winding::tests
run_t feat-csg-gates cargo test --locked -p ifc-lite-geometry --no-fail-fast --features csg_manifold_gate,csg_topology_gate
run_t feat-retained cargo test --locked -p ifc-lite-geometry --no-fail-fast --features retained-runtime

echo "=== N11 GATES SUMMARY ==="
cat "$RES"
rm -f "$RES"
exit "$r"
