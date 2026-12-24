# 1. the three corrected test files, with the assertion texts; 2. every other test file that touches georeferencing; 3. types.
sum() { grep -aE '^ *Tests +[0-9]|^. (pass|fail|skipped) [0-9]' "$TMPDIR/$1" | tr -s ' ' | tr '\n' ' '; }
show() { grep -aE -A16 '^ *(✖|×|FAIL) |AssertionError|error TS' "$TMPDIR/$1" | grep -av 'SpatialHierarchyBuilder' | cut -c1-400 | head -${2:-120}; }
run() { n=$1; shift; "$@" > "$TMPDIR/$n" 2>&1; rc=$?; echo "RC $rc $n $(sum $n)"; [ $rc = 0 ] || show $n; }
vw() { TEST_PATTERN="$1" VIEWER_TEST_CONCURRENCY=2 pnpm --filter @ifc-lite/viewer test; }
run corrected vw 'ExportDialog.ifcx-georef|GeoreferenceTab.projectionKind|use-location-georeference'
REST=$(grep -rlE 'setGeorefField|IFCMAPCONVERSION|xAxisAbscissa|mapConversion|PROJECTEDCRS' apps/viewer/src --include='*.test.ts' --include='*.test.tsx' | grep -vE 'ExportDialog.ifcx-georef|GeoreferenceTab.projectionKind|use-location-georeference' | sed 's#^apps/viewer/##' | paste -sd'|' -)
run viewer-georef vw "$REST"
for p in parser export georef-check sdk create cli mcp; do
  F=$(cd packages/$p && grep -rlE 'IFCMAPCONVERSION|xAxisAbscissa|mapConversion|PROJECTEDCRS|georef' src test --include='*.test.ts' 2>/dev/null)
  [ -n "$F" ] && run "$p-georef" bash -c 'cd "packages/$1" && shift && pnpm exec vitest run --maxWorkers=2 "$@"' _ "$p" $F
done
for d in apps/viewer packages/parser packages/export packages/georef-check packages/site-context packages/sdk; do run "types-$(basename $d)" bash -c "cd $d && node ../../scripts/typecheck-tests.mjs"; done
exit 0
