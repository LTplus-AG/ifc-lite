B=8a09c0da6a692f6bee183e6a35739e77fad53277
O="$TMPDIR/o"; mkdir -p "$O"
vt(){ n=$1; shift; (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-reporter=tap --test-concurrency=2 "$@") > "$O/$n" 2>&1; echo "RESULT $n exit=$?"; grep -aE "^# (tests|pass|fail|cancelled|skipped) " "$O/$n"; grep -aE "^ *not ok |# SKIP" "$O/$n" | cut -c1-200 | head -30; grep -aE "^ *error: " "$O/$n" | cut -c1-200 | head -12; }
git cat-file -e "$B^{commit}" 2>/dev/null || git fetch -q origin "$B"
vt with-fix src/lib/geometry-backing/readback-raycast-feeder.test.ts src/lib/geometry-backing/stored-placement.test.tsx src/lib/drawing/drawing-geometry-source.test.ts src/utils/instancedExport.readback.test.ts src/components/viewer/useModelRotationSync.test.ts src/lib/clash/clash-released-shapes.test.ts src/lib/geometry-backing/moved-shapes.test.tsx src/components/viewer/exploded-arrivals.test.tsx src/hooks/useLevelDisplayEffect.drag.test.tsx src/components/viewer/released-storey-switch.test.tsx src/lib/geometry-backing/turned-records.test.ts src/components/viewer/undrawn-moves.test.tsx src/lib/level-targets.test.ts src/lib/geometry-backing/store-backing-tap.test.ts src/lib/geometry-backing/generation-replay.test.ts src/lib/model-placement/rotation-bake.test.ts src/lib/model-placement/rotation-bake-scene.test.ts src/store/slices/dataSlice.test.ts
(cd apps/viewer && node ../../scripts/typecheck-tests.mjs) > "$O/types" 2>&1; echo "RESULT test-types exit=$?"; grep "error TS" "$O/types" | cut -c1-250 | head
old(){ git diff --name-only --diff-filter=MD "$1" HEAD -- apps/viewer/src | grep -v "\.test\." | grep -v "^apps/viewer/src/test/" | while read -r f; do git checkout -q "$1" -- "$f"; done; }
R=ad111f45a3dd3f5acc65ad2f37a0ebfcce6ada1d
echo "NOW WITH THE CODE BEFORE THE LAST REVIEW'S FIXES (failures expected)"
old "$R"
vt without-review-fixes src/lib/geometry-backing/moved-shapes.test.tsx src/lib/geometry-backing/turned-records.test.ts src/components/viewer/undrawn-moves.test.tsx src/lib/level-targets.test.ts
echo "NOW WITH THE CODE BEFORE THE WHOLE BRANCH (failures expected)"
old "$B"
vt without-fix src/lib/geometry-backing/moved-shapes.test.tsx src/components/viewer/exploded-arrivals.test.tsx src/hooks/useLevelDisplayEffect.drag.test.tsx src/components/viewer/released-storey-switch.test.tsx
