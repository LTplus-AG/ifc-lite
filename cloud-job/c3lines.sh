#!/bin/bash
# Exact panic lines of the failed tests of four candidates, cut into parts of at most 1500 bytes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
t() { local label=$1; shift; "$@" >$W/x.log 2>&1; local rc=$?
  cp $W/x.log "$W/full-$(echo $label | tr -cd 'a-z0-9_').log"
  echo "== $label rc=$rc"; grep -aE '1007-metrics|^test result' $W/x.log
  awk '/panicked at/{p=1} /^(note: run with|test |failures:|running )/{p=0} p' $W/x.log
  grep -aiE 'failures' $W/x.log | grep -avE '^failures:$|^test result'
  grep -aE '^error(\[|:)' $W/x.log | head -3; }
P="cargo test -p ifc-lite-geometry --no-fail-fast"
{
go 34b3733cd92ddeb550bcd502aba738220f2e460a
t "1 corners_in_a_row" $P --lib corners_in_a_row_are_each_found_again -- --nocapture
t "2 issue_1007 candidate" $P --test issue_1007_real_opening_no_bridge -- --nocapture
t "3 split_wall_recess_tilted" $P --test split_wall_recess_tilted each_host_preserves_merge_base -- --nocapture
t "4 issue_129" $P --test triangulation_invariance issue_129_mixed_bool2d_residual_preserves_established_topology -- --nocapture
go 787edb0cc5bc0403588430b7dcdce8d5a86add73
t "2 issue_1007 parent 787edb0c" $P --test issue_1007_real_opening_no_bridge -- --nocapture
} > $W/all.txt 2>&1
split -C 1800 -d $W/all.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/all.txt)"
