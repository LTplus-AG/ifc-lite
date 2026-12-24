#!/bin/bash
# All proofs for #14933 in one job. Prints only RESULT lines.
export CARGO_TERM_COLOR=never CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export FIX=8f66089fa1993cfb24a45db582c9f2daff8405e7 RED=57b19d57e3b9fc9ce992506c66ef3343f7622c7f DIAG=7af5af3ac6c3ea9b3fa09ed636b630646491cb2b MAIN=68c73bb8562afc72e8d9454b6e8c1ecb163c6cab PR=5a9b6e2ca5dc842dad9526d451ed1610e21f943b
export O=$HOME/a10; mkdir -p "$O"
git fetch -q origin $FIX $RED $DIAG $MAIN $PR || { echo "RESULT fetch failed"; exit 1; }
for n in FIX RED DIAG MAIN PR; do git worktree add -q --detach "$O/$n" "${!n}" || { echo "RESULT checkout $n failed"; exit 1; }; done
( cd "$O/FIX" && node scripts/fixtures/fetch-fixtures.mjs ara3d/AC20-FZK-Haus.ifc ara3d/duplex.ifc ara3d/advanced_model.ifc > "$O/fixtures.log" 2>&1 ) || echo "RESULT fixtures failed"
job() {
  n=$1; cd "$O/$n" || exit 1; export CARGO_TARGET_DIR=$O/target-$n; G="-p ifc-lite-geometry"
  t() { local l=$1; shift; "$@" > "$O/$n-$l.log" 2>&1; echo "$?" > "$O/$n-$l.rc"; }
  case $n in
    FIX) t nine cargo test $G --test issue_14933_fine_arc_cut --no-fail-fast
         t consolidate cargo test $G --lib --no-fail-fast consolidate
         t quality env IFC_LITE_REQUIRE_FIXTURES=1 cargo test $G --test csg_quality_regression --no-fail-fast
         t clippy cargo clippy $G --all-targets -- -D warnings ;;
    RED) t nine cargo test $G --test issue_14933_fine_arc_cut --no-fail-fast
         t unit cargo test $G --lib --no-fail-fast issue_14933 ;;
    *)   t probe cargo test --release $G --features csg_capture --test zz_a10_stages -- --nocapture --test-threads=1 ;;
  esac
}
export -f job
printf '%s\n' FIX DIAG RED MAIN PR | xargs -P 3 -I{} bash -c 'job {}'
cd "$O"
for f in FIX-nine FIX-consolidate FIX-quality FIX-clippy RED-nine RED-unit DIAG-probe MAIN-probe PR-probe; do
  echo "RESULT $f exit=$(cat $f.rc) $(grep -aE '^test result' $f.log | cut -d';' -f1,2 | tr '\n' ' ')$(grep -aE '^error' $f.log | head -2 | cut -c1-120 | tr '\n' ' ')"
done
grep -ahE '^test .*FAILED' FIX-*.log RED-*.log /dev/null | sort | uniq -c | sed -E 's/^ */RESULT failed x/' | cut -c1-150
grep -ahE '^r (3|10), ' FIX-nine.log | cut -c1-150 | sed 's/^/RESULT FIX open: /'
for n in MAIN PR DIAG; do echo "RESULT $n: raw, merged, final = triangles/open exact/open 0.1mm/slivers"
  grep -a '^ZZ r' $n-probe.log | sed -E "s/^ZZ (.*) cutter [^ ]+/RESULT $n \1/" | cut -c1-150; done
grep -a '^ZD' DIAG-probe.log | sed -E 's/(bucket|cells) [0-9]+ ?//g' | sort | uniq -c | sed -E 's/^ */RESULT x/' | cut -c1-170
grep -a '^ZM r' DIAG-probe.log | sed 's/^ZM/RESULT mm/' | cut -c1-110
