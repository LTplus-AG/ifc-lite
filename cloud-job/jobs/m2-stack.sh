B=8a09c0da6a692f6bee183e6a35739e77fad53277
O="$TMPDIR/o"; mkdir -p "$O"
vt(){ n=$1; shift; (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-reporter=tap --test-concurrency=2 "$@") > "$O/$n" 2>&1; echo "RESULT $n exit=$?"; grep -aE "^# (tests|pass|fail|cancelled|skipped) " "$O/$n"; grep -aE "^ *not ok |# SKIP" "$O/$n" | cut -c1-200 | head -30; grep -aE "^ *error: " "$O/$n" | cut -c1-200 | head -12; }
git cat-file -e "$B^{commit}" 2>/dev/null || git fetch -q origin "$B"
vt with-fix src/lib/geometry-backing/readback-raycast-feeder.test.ts src/lib/geometry-backing/stored-placement.test.tsx src/lib/drawing/drawing-geometry-source.test.ts src/utils/instancedExport.readback.test.ts src/components/viewer/useModelRotationSync.test.ts src/lib/clash/clash-released-shapes.test.ts src/lib/geometry-backing/moved-shapes.test.tsx src/components/viewer/exploded-arrivals.test.tsx src/hooks/useLevelDisplayEffect.drag.test.tsx src/components/viewer/released-storey-switch.test.tsx
(cd apps/viewer && node ../../scripts/typecheck-tests.mjs) > "$O/types" 2>&1; echo "RESULT test-types exit=$?"; grep "error TS" "$O/types" | cut -c1-250 | head
git diff --name-only --diff-filter=MD "$B" HEAD -- apps/viewer/src | grep -v "\.test\." | while read -r f; do git checkout -q "$B" -- "$f"; done
echo "NOW WITH THE OLD CODE (failures expected)"
vt without-fix src/lib/geometry-backing/moved-shapes.test.tsx src/components/viewer/exploded-arrivals.test.tsx src/hooks/useLevelDisplayEffect.drag.test.tsx src/components/viewer/released-storey-switch.test.tsx
