#!/bin/bash
# C3 #14824 R5 job H. $1 = 1 (clippy, workspace) or 2 (census, recess).
M=7e1e6d919ee1d01d01b472f38f063feb1c888a5a; MN=4cd0fb8919c52561b82dcf0431ce1f649b65c2df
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
export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
census="cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance --no-fail-fast"
i129="cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance -- --exact --nocapture issue_129_mixed_bool2d_residual_preserves_established_topology"
{
go $M
if [ "$1" = 1 ]; then
  ( unset CARGO_PROFILE_DEV_OPT_LEVEL CARGO_PROFILE_TEST_OPT_LEVEL; t H1-clippy cargo clippy --locked --workspace --all-targets -- -D warnings ); rm -rf target
  cargo install cargo-nextest --locked --root $W/tools >$W/ni.log 2>&1 || echo "nextest install FAILED"
  run=(cargo nextest run --locked --workspace --profile ci --no-fail-fast)
  "${run[@]}" >$W/N.log 2>&1; rc=$?
  echo "H2-nextest rc=$rc $(grep -a 'Summary \[' $W/N.log | sed -E 's/.*\] +//' | tail -1)"
  if [ $rc != 0 ]; then
    grep -a -m4 -E '^error(\[|:)|No space|could not compile' $W/N.log | cut -c1-150
    grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $W/N.log | sed -E 's/.*\) +//' | sort -u >$W/failed.txt
    echo "failed=$(wc -l <$W/failed.txt)"; head -10 $W/failed.txt | cut -c1-130
    grep -a -A3 'panicked at' $W/N.log | grep -avE '^note|^--' | awk '!s[$0]++' | cut -c1-130 | head -c 450; echo
    if [ -s $W/failed.txt ]; then
      E=$(awk '{printf "%stest(=%s)", (NR>1?" | ":""), $NF}' $W/failed.txt)
      go $MN
      "${run[@]}" -E "$E" >$W/base.log 2>&1; rc=$?
      echo "MAIN rerun of those rc=$rc $(grep -a 'Summary \[' $W/base.log | sed -E 's/.*\] +//' | tail -1)"
      grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $W/base.log | sed -E 's/.*\) +/MAINFAIL /' | sort -u | head -8 | cut -c1-130
    fi
  fi
else
  t H3-census $census
  t H3-129-routeoff env IFC_LITE_PRISM_CUT=0 $i129
  t H4-recess-manifold cargo test -p ifc-lite-geometry --features csg_manifold_gate --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast
  if grep -lqaE '^test result: FAILED|^error' $W/H*.log; then
    echo "RED above: same commands on plain main"; go $MN
    t main-H3-census $census
    t main-H3-129-routeoff env IFC_LITE_PRISM_CUT=0 $i129
    t main-H4-recess-manifold cargo test -p ifc-lite-geometry --features csg_manifold_gate --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast
  fi
fi
df -h . | tail -1
} 2>&1
