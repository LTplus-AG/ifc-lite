# Types, the ten test files of this commit, then the two changed test files as they were before, for their red names.
H=$(cd "$(dirname "$0")" && pwd); bad=0
pnpm --filter @ifc-lite/viewer typecheck > "$TMPDIR/ty" 2>&1; r=$?; echo "RC $r viewer types"; [ $r = 0 ] || { bad=1; grep 'error TS' "$TMPDIR/ty" | head -20 | sed 's/^/RC /'; }
(cd apps/viewer && node ../../scripts/typecheck-tests.mjs) > "$TMPDIR/tt" 2>&1; r=$?; echo "RC $r test types"; [ $r = 0 ] || { bad=1; grep -E 'error|TS[0-9]' "$TMPDIR/tt" | head -20 | sed 's/^/RC /'; }
bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx src/lib/agent-tools/operations/authoring-writes.test.ts src/lib/model-placement/history-locks.test.ts src/components/viewer/useModelPlacementPersistence.savedFrames.test.tsx src/components/viewer/useModelPlacementPersistence.test.tsx src/lib/model-placement/placement-frame-key-rtc.test.ts src/lib/model-placement/persistence.test.ts src/lib/model-placement/manifest.test.ts src/hooks/ingest/federationRtcRebase.test.ts || bad=1
echo "RC ==== below: the two test files of 532bfe340b, red expected"
git fetch -q origin 532bfe340be1f59fb346d69af7f1d705ff427516
git checkout -q 532bfe340be1f59fb346d69af7f1d705ff427516 -- apps/viewer/src/hooks/useIfcFederation.savedHeading.test.tsx apps/viewer/src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx || bad=1
bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx
git checkout -q HEAD -- apps/viewer; exit $bad
