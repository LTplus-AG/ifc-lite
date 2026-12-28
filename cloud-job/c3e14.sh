#!/bin/bash
# C3 #14824 job E: seams_14824 dumps. Measurement only.
R4=d1714b0cb6c0f11e095bdf7924ab0914c91f5d86; BA=ab7ae6eab0be5b68ca08adb7d0dfda95a4210daa
W=$HOME/err; O=$W/o; mkdir -p $O; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 IFC_LITE_REQUIRE_FIXTURES=1
git worktree add -q --detach $W/repo HEAD && cd $W/repo
for h in r4:$R4 base:$BA; do
  n=${h%%:*}; s=${h#*:}
  git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s"
  git checkout -q -f --detach "$s"; echo "-- $n HEAD $(git rev-parse HEAD)"
  for f in plain manifold; do
    ft=""; [ $f = manifold ] && ft="--features csg_manifold_gate"
    for r in default exact; do
      k=$n-$f-$r
      ( unset IFC_LITE_PRISM_CUT IFC_LITE_VOID_2D IFC_LITE_RECT_FAST
        [ $r = exact ] && export IFC_LITE_PRISM_CUT=0 IFC_LITE_VOID_2D=0 IFC_LITE_RECT_FAST=0
        SEAMS_ROUTE=$r cargo test -p ifc-lite-geometry $ft --test split_wall_recess_tilted -- --exact seams_14824 --nocapture >$W/$k.log 2>&1 )
      rc=$?
      grep -o 'S14 .*' $W/$k.log > $O/$k.txt
      echo "$k rc=$rc lines=$(wc -l <$O/$k.txt) H=$(grep -c '^S14 H' $O/$k.txt) E=$(grep -c '^S14 E' $O/$k.txt) bytes=$(wc -c <$O/$k.txt) sha=$(sha256sum $O/$k.txt | cut -c1-16)"
      [ $rc = 0 ] || grep -a -A3 -E 'panicked at|^error' $W/$k.log | head -6 | cut -c1-160
    done
  done
done
# data-only orphan commit: every line must be a measurement line, no paths or addresses
bad=$(cat $O/*.txt | grep -cvE '^S14 [HE] '); leak=$(cat $O/*.txt | grep -cE '/Users/|/home/|\.t3/|@|ghp_|sk-ant'); big=$(du -sk $O | cut -f1)
echo "scan bad=$bad leak=$leak kib=$big"
if [ $bad = 0 ] && [ $leak = 0 ] && [ $big -lt 20000 ]; then
  export GIT_INDEX_FILE=$W/idx
  for p in $O/*.txt; do git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters $p),s14/$(basename $p)"; done
  export GIT_AUTHOR_NAME="Louis Trümpler" GIT_AUTHOR_EMAIL=78563314+louistrue@users.noreply.github.com GIT_COMMITTER_NAME="Louis Trümpler" GIT_COMMITTER_EMAIL=78563314+louistrue@users.noreply.github.com
  c=$(git commit-tree $(git write-tree) -m "chore: temporary measurement data")
  git push -q origin "$c:refs/heads/cloud/c3r4-seams-out-d1714b0c" >$W/push.log 2>&1; echo "push rc=$? commit=$c"; tail -3 $W/push.log | cut -c1-200
fi
df -h . | tail -1
