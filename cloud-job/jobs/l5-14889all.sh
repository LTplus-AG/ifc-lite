#!/bin/bash
# #14889 on its new commit: types and ten test files with error texts; the test files before the repair; older viewer code; the breaks
H=$(cd "$(dirname "$0")" && pwd); bad=0; NEW=src/hooks/useIfcFederation.savedHeading.test.tsx; PANEL=src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx
GLB=apps/viewer/src/components/viewer/zz-glb.test.ts; OLD=b7b0f713dae9a7a0a569f3c0c758376ce8a74d3f
CODE="lib/model-placement/state.ts lib/model-placement/persistence.ts lib/model-placement/manifest.ts lib/model-placement/two-point-align-apply.ts components/viewer/useModelPlacementPersistence.ts"
have() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" || echo "RC COMMIT NOT FOUND $1"; }
for c in $OLD d49906f52574217e75e46e278b0da0a4bd415eb4 87f24767681f3c79b1395bd5d1e75362ad85b0eb 09af3d9a1efbf09225416a10af5ca25e1ed98054 4ac5bb01bda6775d398ff47dfcc04359cc479e68 63e808607fc8d0699fe97abb7d7b1322a73ec7f5; do have $c; done
printf '%s\n' "pnpm --filter @ifc-lite/viewer typecheck" "cd apps/viewer && node ../../scripts/typecheck-tests.mjs" > "$TMPDIR/types.list"
mv $GLB "$TMPDIR/"; echo "RC ==== 1 types with the fix"; bash "$H/l5-cmds.sh" "$TMPDIR/types.list" 2 || bad=1
echo "RC ==== 2 ten files with the fix: 172 green expected"
PAR=2 bash "$H/l5-tests.sh" $NEW $PANEL src/lib/agent-tools/operations/authoring-writes.test.ts src/lib/model-placement/history-locks.test.ts src/components/viewer/useModelPlacementPersistence.savedFrames.test.tsx src/components/viewer/useModelPlacementPersistence.test.tsx src/lib/model-placement/placement-frame-key-rtc.test.ts src/lib/model-placement/persistence.test.ts src/lib/model-placement/manifest.test.ts src/hooks/ingest/federationRtcRebase.test.ts || bad=1
# counts and the names of all red tests of one file in a copy
names() { local d=$1 f=$2 t="$TMPDIR/n-$1"; mkdir -p "$t"; TMPDIR="$t" VD=apps/$d PAR=1 bash "$H/l5-tests.sh" $f > "$t/full" 2>&1; grep -E '^RC [0-9MISSING]+ .*(tests|FILE)' "$t/full"; grep -E '^RC RED ' "$t/full" | cut -c1-190; }
cp -a apps/viewer apps/viewer-r0; for f in $NEW $PANEL; do git show "$OLD:apps/viewer/$f" > apps/viewer-r0/$f; done
(names viewer-r0 $NEW > "$TMPDIR/r0a"; TMPDIR="$TMPDIR/p0" ; mkdir -p "$TMPDIR"; VD=apps/viewer-r0 PAR=1 bash "$H/l5-tests.sh" $PANEL > "$TMPDIR/../r0b" 2>&1) &
i=0; for c in d49906f52574217e75e46e278b0da0a4bd415eb4 87f24767681f3c79b1395bd5d1e75362ad85b0eb 09af3d9a1efbf09225416a10af5ca25e1ed98054; do i=$((i+1)); cp -a apps/viewer apps/viewer-r$i
  for f in $CODE; do git show "$c:apps/viewer/src/$f" > apps/viewer-r$i/src/$f || echo "RC COPY FAILED $c $f"; done; names viewer-r$i $NEW > "$TMPDIR/r$i" & done; wait
echo "RC ==== 3 test files before the repair: 7 red expected (6 here, 1 in the panel file)"; cat "$TMPDIR/r0a" "$TMPDIR/r0b"
echo "RC ==== 4a code of d49906f525: 1 red expected"; cat "$TMPDIR/r1"; echo "RC ==== 4b code of 87f2476768: 11 red expected"; cat "$TMPDIR/r2"; echo "RC ==== 4c code of 09af3d9a1e: 17 red expected"; cat "$TMPDIR/r3"
rm -rf apps/viewer-r?
[ $bad = 0 ] || { echo "RC STOPPED: types or tests are red with the fix, so the breaks were not run"; exit 1; }
mv "$TMPDIR/zz-glb.test.ts" $GLB
for k in 1 2; do cp -a apps/viewer apps/viewer-m$k; (cd apps/viewer-m$k && SHARD=$k/3 node zz-n.mjs > "$TMPDIR/m$k" 2>&1; echo "RC part $k exit $?" >> "$TMPDIR/m$k") & done; (cd apps/viewer && SHARD=0/3 node zz-n.mjs > "$TMPDIR/m0" 2>&1; echo "RC part 0 exit $?" >> "$TMPDIR/m0"); wait
cat "$TMPDIR/m0" "$TMPDIR/m1" "$TMPDIR/m2" > "$TMPDIR/breaks"; echo "RC ==== 5 breaks"; awk -f "$H/l5-breaks.awk" "$TMPDIR/breaks"; rm -rf apps/viewer-m1 apps/viewer-m2
