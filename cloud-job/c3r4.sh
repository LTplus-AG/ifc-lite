#!/bin/bash
# C3 #14824 R4: validation run. $1 = A or BC.
C=1bfdaf686710ff3fc58cb37cbb9cc5bacdc7956c; M=c8ba1fe59f8f559520a047620c1a11c5b2997083; RD=a4706b6aaf754717cace7349b9cef0a1372df15b
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$W/tools/bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; echo "-- HEAD ${1:0:8} fixtures rc=$? dirty=$(git status --porcelain | wc -l)"; }
t() { local n=$1; shift; "$@" >$W/$n.log 2>&1; local rc=$?
  echo "$n rc=$rc $(grep -aE '^test result' $W/$n.log | awk '{p+=$4; f+=$6; i+=$8} END{print "pass="p+0" fail="f+0" ign="i+0}') $(grep -aE 'Summary \[' $W/$n.log | sed -E 's/.*\] +//' | tail -1)"
  [ $rc = 0 ] && return
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $W/$n.log | sed -E 's/.*\) +//' | sort -u | head -6 | sed 's/^/ F /' | cut -c1-140
  grep -a -A5 -E 'panicked at|^error(\[|:)' $W/$n.log | grep -av '^note' | awk '!s[$0]++' | head -14 | cut -c1-170 | head -c 700; echo; }
census="cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance"
i129="$census -- --exact --nocapture issue_129_mixed_bool2d_residual_preserves_established_topology"
{
export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
if [ "$1" = A ]; then
  go $C
  ( unset CARGO_PROFILE_DEV_OPT_LEVEL CARGO_PROFILE_TEST_OPT_LEVEL; t A1-clippy cargo clippy --locked --workspace --all-targets -- -D warnings ); rm -rf target
  cargo install cargo-nextest --locked --root $W/tools >$W/ni.log 2>&1 || echo "nextest install FAILED"
  t A2-nextest cargo nextest run -p ifc-lite-geometry --profile ci
  t A3-129-routeoff env IFC_LITE_PRISM_CUT=0 $i129
  t A4-census $census -- --nocapture
  t A5-recess cargo test -p ifc-lite-geometry --features csg_manifold_gate --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast
else
  go $M
  t B3-129-routeoff env IFC_LITE_PRISM_CUT=0 $i129
  t B4-census $census -- --nocapture
  go $RD
  t C-consolidate cargo test -p ifc-lite-geometry --lib csg::consolidate --no-fail-fast
  t C-1007-tilted cargo test -p ifc-lite-geometry --test issue_1007_real_opening_no_bridge --test split_wall_recess_tilted --no-fail-fast
fi
df -h . | tail -1
} 2>&1
