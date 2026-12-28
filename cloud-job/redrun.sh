#!/bin/bash
# Exact panic lines of the failed tests of four candidates, cut into parts of at most 1500 bytes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
r() { local label=$1; shift; "$@" >$W/x.log 2>&1; local rc=$?
  echo "R $label rc=$rc $(grep -aE '^test result' $W/x.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
  grep -aE '^test .* FAILED$|^error(\[|:)' $W/x.log | head -6 | cut -c1-110; grep -aA2 'panicked at' $W/x.log | head -6 | cut -c1-140; }
A="cargo test -p ifc-lite-geometry --no-fail-fast --test issue_14697_touching_openings_sheet"
B="cargo test -p ifc-lite-geometry --no-fail-fast --test issue_15467_overlapping_sloped_openings"
go 25eba752924acdfb648f90a7216dc028e4a3239d; r c6-green $A
r c6-determinism cargo test -p ifc-lite-processing --test mesh_determinism
go 8451fc10c70d62902191aec89bc45a1369b5c72c; r c6-red $A
go d10534876b57a570dd443254869d23b87a1411f6; r c4-green $B
go 3629beac5373aa8023449e6b8fdc356febfb3649; r c4-red $B
