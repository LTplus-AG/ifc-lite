# Types and the ten test files of this commit; then the tests without the fix, then the old tests: red expected in both
H=$(cd "$(dirname "$0")" && pwd); bad=0
pnpm --filter @ifc-lite/viewer typecheck > "$TMPDIR/ty" 2>&1; r=$?; echo "RC $r viewer types"; [ $r = 0 ] || { bad=1; grep 'error TS' "$TMPDIR/ty" | head -20 | sed 's/^/RC /'; }
(cd apps/viewer && node ../../scripts/typecheck-tests.mjs) > "$TMPDIR/tt" 2>&1; r=$?; echo "RC $r test types"; [ $r = 0 ] || { bad=1; grep -E 'error|TS[0-9]' "$TMPDIR/tt" | head -20 | sed 's/^/RC /'; }
bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx src/lib/agent-tools/operations/authoring-writes.test.ts src/lib/model-placement/history-locks.test.ts src/components/viewer/useModelPlacementPersistence.savedFrames.test.tsx src/components/viewer/useModelPlacementPersistence.test.tsx src/lib/model-placement/placement-frame-key-rtc.test.ts src/lib/model-placement/persistence.test.ts src/lib/model-placement/manifest.test.ts src/hooks/ingest/federationRtcRebase.test.ts || bad=1
at() { git fetch -q origin "$1"; git checkout -q "$1" -- apps/viewer/src || bad=1; }
echo "RC ==== ceb5506200: new tests without the text about a failed load, 1 red expected"; at ceb550620060a53910ba9661ab148946f402340e; bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx
echo "RC ==== 116b83f194: new tests without the notice, 10 red expected"; at 116b83f194495b0a94c520b595fbd3ac9d967eb0; bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx
echo "RC ==== 55cf9bc7cf: new tests without the fix, 7 red expected"; at 55cf9bc7cfa59c41a864d515dcd71a16fedfa2b3; bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx
echo "RC ==== 532bfe340b: old tests, 7 red expected"; at 532bfe340be1f59fb346d69af7f1d705ff427516; bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx
git checkout -q HEAD -- apps/viewer; exit $bad
