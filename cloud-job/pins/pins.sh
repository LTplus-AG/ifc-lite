#!/bin/bash
# Values of two pinned tests and of the pinned elements with and without their openings, on three commits.
W=$HOME/pinjob; rm -rf $W; mkdir -p $W; exec > $W/log 2>&1; trap 'tail -c 9000 $W/short.txt > /dev/null; touch $W/done' EXIT
B=5158af8e9d7ff3348522790249648af6a327b21e; F=fcc63a1ac2f83696902e8521dccfd4630ad74d51; A=3de75429a51315aec808fb8695e2c356ddbb3514
git fetch -q origin cloud/14540-fcc63a1a cloud/14136-3de75429; git worktree add -q --detach $W/repo $F && cd $W/repo || exit 1
node scripts/fixtures/fetch-fixtures.mjs; echo "fixtures exit $?" >> $W/short.txt
export IFC_LITE_REQUIRE_FIXTURES=1 CARGO_TERM_COLOR=never CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
X=rust/geometry/examples/i14136_pins.rs; M=tests/models; SN=rust/geometry/tests/snapshots
for c in $B $F $A; do
  git checkout -q -f --detach $c && cp $HOME/i14136_pins.rs $X || exit 1
  echo "== $(git rev-parse HEAD)" >> $W/short.txt; echo "$(date +%T) $c" >> $W/progress
  cargo test -p ifc-lite-geometry --test triangulation_invariance -- --exact issue_4627_candidate_failures_preserve_prior_analytic_cuts issue_7292_rvt_void_cut_hygiene_preserves_exact_closed_boundaries > $W/inv.txt 2>&1; echo "invariance exit $?" >> $W/short.txt; grep -E "^test |regressed hosts|^error" $W/inv.txt | cut -c1-600 >> $W/short.txt
  INSTA_UPDATE=always cargo test -p ifc-lite-geometry --test geometry_correctness_harness > $W/har.txt 2>&1; echo "harness exit $?" >> $W/short.txt; git diff --stat -- $SN >> $W/short.txt; git diff -U0 -- $SN | grep -E "^[-+]" >> $W/short.txt
  cargo build -p ifc-lite-geometry --example i14136_pins > $W/ex.txt 2>&1; echo "example exit $?" >> $W/short.txt; grep -A8 -E "^error" $W/ex.txt | head -20 >> $W/short.txt
  { target/debug/examples/i14136_pins $M/issues/218_IFC-test-lite.ifc units 417; target/debug/examples/i14136_pins $M/various/rvt01.ifc frame 31156,25914,10191,26610; } 2>&1 | grep -v " side " | sed -E 's/spikes ([0-9]+) \{[^}]*\}/spikes \1/' | cut -c1-260 >> $W/short.txt
  if [ $c = $F ]; then sed -i 's/for off in \[0.0, 1.0e-300,/for off in [0.0, f64::from(f32::from_bits(1)),/' rust/geometry/src/router/voids/parity_winding_tests.rs
    cargo test -p ifc-lite-geometry --lib parity::winding_tests > $W/par.txt 2>&1; echo "sliver exit $?" >> $W/short.txt; grep -E "^test " $W/par.txt | cut -c1-200 >> $W/short.txt; fi
done; echo "END" >> $W/short.txt
