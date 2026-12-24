# In copies of apps/viewer, side by side: the earlier states of #14889 that must be red; then the breaks
H=$(cd "$(dirname "$0")" && pwd); bad=0
printf '%s\n' "pnpm --filter @ifc-lite/viewer typecheck" "cd apps/viewer && node ../../scripts/typecheck-tests.mjs" > "$TMPDIR/types.list"
mv apps/viewer/src/components/viewer/zz-glb.test.ts "$TMPDIR/"; bash "$H/l5-cmds.sh" "$TMPDIR/types.list" 2 || bad=1; mv "$TMPDIR/zz-glb.test.ts" apps/viewer/src/components/viewer/
echo "RC ==== with the fix: 172 green expected (plus one test of the job itself)"; (cd apps/viewer && node zz-n.mjs short) || bad=1
[ $bad = 0 ] || { echo "STOPPED: types or tests are red with the fix, so the red states and the breaks say nothing"; exit 1; }
red() { local n=$1 sha=$2 d=apps/viewer-red-$1; shift 3; export TMPDIR="$TMPDIR/red-$n/"; mkdir -p "$TMPDIR"
  { git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch -q origin "$sha"; } && git archive "$sha:apps/viewer" src | tar -x -C "$d" || { echo "RC COPY FAILED $sha"; return; }
  VD=$d PAR=1 bash "$H/l5-tests.sh" "$@"; }
N=0; for x in "ceb550620060a53910ba9661ab148946f402340e|1 red expected" "116b83f194495b0a94c520b595fbd3ac9d967eb0|10 red expected" "55cf9bc7cfa59c41a864d515dcd71a16fedfa2b3|7 red expected" "532bfe340be1f59fb346d69af7f1d705ff427516|old tests, 7 red expected"; do N=$((N+1)); sha=${x%%|*}
  git fetch -q origin "$sha"; cp -a apps/viewer "apps/viewer-red-$N"; rm -rf "apps/viewer-red-$N/src"; F="src/hooks/useIfcFederation.savedHeading.test.tsx"; [ $N = 4 ] && F="$F src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx"
  (red $N $sha "" $F) > "$TMPDIR/out-$N" 2>&1 & eval "L$N=\"$sha: ${x#*|}\""; done; wait
for n in 1 2 3 4; do eval "echo \"RC ==== \$L$n\""; cat "$TMPDIR/out-$n"; done
rm -rf apps/viewer-red-1 apps/viewer-red-2 apps/viewer-red-3 apps/viewer-red-4
for k in 1 2; do cp -a apps/viewer apps/viewer-m$k; (cd apps/viewer-m$k && SHARD=$k/3 node zz-n.mjs > "$TMPDIR/m$k" 2>&1; echo "RC part $k $?" >> "$TMPDIR/m$k") & done; (cd apps/viewer && SHARD=0/3 node zz-n.mjs); echo "RC part 0 $?"; wait
cat "$TMPDIR/m1" "$TMPDIR/m2"; rm -rf apps/viewer-m1 apps/viewer-m2
