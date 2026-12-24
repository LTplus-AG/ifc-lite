# Types and the ten test files of this commit; then, side by side in copies of apps/viewer, the earlier states that must be red
H=$(cd "$(dirname "$0")" && pwd); bad=0
printf '%s\n' "pnpm --filter @ifc-lite/viewer typecheck" "cd apps/viewer && node ../../scripts/typecheck-tests.mjs" > "$TMPDIR/types.list"
bash "$H/l5-cmds.sh" "$TMPDIR/types.list" 2 || bad=1
bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx src/lib/agent-tools/operations/authoring-writes.test.ts src/lib/model-placement/history-locks.test.ts src/components/viewer/useModelPlacementPersistence.savedFrames.test.tsx src/components/viewer/useModelPlacementPersistence.test.tsx src/lib/model-placement/placement-frame-key-rtc.test.ts src/lib/model-placement/persistence.test.ts src/lib/model-placement/manifest.test.ts src/hooks/ingest/federationRtcRebase.test.ts || bad=1
red() { local n=$1 sha=$2 d=apps/viewer-red-$1; shift 3; export TMPDIR="$TMPDIR/red-$n/"; mkdir -p "$TMPDIR"
  { git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch -q origin "$sha"; } && git archive "$sha:apps/viewer" src | tar -x -C "$d" || { echo "RC COPY FAILED $sha"; return; }
  VD=$d PAR=1 bash "$H/l5-tests.sh" "$@"; }
N=0; for x in "ceb550620060a53910ba9661ab148946f402340e|1 red expected" "116b83f194495b0a94c520b595fbd3ac9d967eb0|10 red expected" "55cf9bc7cfa59c41a864d515dcd71a16fedfa2b3|7 red expected" "532bfe340be1f59fb346d69af7f1d705ff427516|old tests, 7 red expected"; do N=$((N+1)); sha=${x%%|*}
  git fetch -q origin "$sha"; cp -a apps/viewer "apps/viewer-red-$N"; rm -rf "apps/viewer-red-$N/src"; F="src/hooks/useIfcFederation.savedHeading.test.tsx"; [ $N = 4 ] && F="$F src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx"
  (red $N $sha "" $F) > "$TMPDIR/out-$N" 2>&1 & eval "L$N=\"$sha: ${x#*|}\""; done; wait
for n in 1 2 3 4; do eval "echo \"RC ==== \$L$n\""; cat "$TMPDIR/out-$n"; done
rm -rf apps/viewer-red-1 apps/viewer-red-2 apps/viewer-red-3 apps/viewer-red-4; exit $bad
