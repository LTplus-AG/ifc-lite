#!/bin/bash
# Exact panic lines of the failed tests of four candidates, cut into parts of at most 1500 bytes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
m() { local label=$1; shift; "$@" >$W/x.log 2>&1; local rc=$?; cp $W/x.log "$W/full-$(echo $label | tr -cd 'A-Za-z0-9_').log"
  echo "== $label rc=$rc $(grep -aE '^test result' $W/x.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
  grep -aoE '(M129|M1007|\[1007-metrics\]).*' $W/x.log; grep -aE '^error(\[|:)' $W/x.log | head -3 | cut -c1-200; }
f() { local label=$1; shift; "$@" >$W/x.log 2>&1; local rc=$?; cp $W/x.log "$W/full-$(echo $label | tr -cd 'A-Za-z0-9_').log"
  echo "== $label rc=$rc $(grep -aE '^test result' $W/x.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
  grep -aE '^test .* FAILED$' $W/x.log; awk '/panicked at/{p=1} /^(note: run with|test |failures:|running )/{p=0} p' $W/x.log; grep -aE '^error(\[|:)' $W/x.log | head -3 | cut -c1-200; }
G="cargo test -p ifc-lite-geometry --no-fail-fast"
{
for side in DRAFT:c1f0b895fb2f39874c7afe3af2bd54ae4dfe3a94 BASE:3c85c342f4a7a62897ed9938dd5591c113cb1f4d; do s=${side%%:*}; go ${side#*:}
  m "$s 1 issue_1007" $G --test issue_1007_real_opening_no_bridge -- --nocapture --test-threads=1
  m "$s 2 measure_14824" $G --features triangulation-alt --test triangulation_invariance measure_14824 -- --exact --nocapture
  m "$s 3 measure_14824 PRISM_CUT=0" env IFC_LITE_PRISM_CUT=0 $G --features triangulation-alt --test triangulation_invariance measure_14824 -- --exact --nocapture
  if [ $s = DRAFT ]; then
    f "$s 4 lib csg::consolidate" $G --lib csg::consolidate
    f "$s 5 split_wall_recess" $G --test split_wall_recess --test split_wall_recess_tilted
  fi
  f "$s 6 split_wall_recess manifold_gate" $G --features csg_manifold_gate --test split_wall_recess --test split_wall_recess_tilted
done
} > $W/all.txt 2>&1
split -C 1800 -d $W/all.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/all.txt)"
