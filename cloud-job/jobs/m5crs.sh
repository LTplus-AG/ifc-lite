# The corrected EPSG:4326 test and everything that reads the changed texts; then the test without the refusal.
sum() { grep -aE '^. (pass|fail|skipped) [0-9]' "$TMPDIR/$1" | tr '\n' ' '; }
run() { n=$1; TEST_PATTERN="$2" VIEWER_TEST_CONCURRENCY=2 pnpm --filter @ifc-lite/viewer test > "$TMPDIR/$n" 2>&1; rc=$?; echo "RC $rc $n $(sum $n)"; [ $rc = 0 ] || grep -aE -A12 '^ *✖ |AssertionError|IFCPROJECTEDCRS' "$TMPDIR/$n" | cut -c1-300 | head -60; }
run HEAD-viewer 'Georef|georef|epsg|src/i18n|refusal|adapters/placement'
F=apps/viewer/src/lib/geo/georef-edit-refusal.ts
perl -0pi -e 's/inferMapUnitScaleFromLabel\(normalizeMapUnitName\(String\(unit\)\)\) === undefined/false/' $F
git diff --quiet -- $F && echo "RC 1 nothing changed in $F"
run OLD-no-unit-refusal 'GeoreferencingPanel.crs-edit'
git checkout -q HEAD -- $F
exit 0
