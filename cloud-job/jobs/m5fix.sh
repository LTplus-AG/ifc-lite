HERE=$(cd "$(dirname "$0")/.." && pwd)
OLD=8d2feb0a07e8f48fed44c15bfba3d058e8b00d5b
t() { n=$1; shift; "$@" > "$TMPDIR/$n" 2>&1; rc=$?; echo "RC $rc $n $(grep -aE '^ *Tests +[0-9]|^. (pass|fail|skipped) [0-9]' "$TMPDIR/$n" | tr -s ' ' | tr '\n' ' ' | cut -c1-120)"; }
node "$HERE/jobs/m5add.mjs" rust/export/tests/fixtures/step_log_parity_vectors.json && cp "$HERE/jobs/m5gen.mjs" packages/export/gen.tmp.mjs && ( cd packages/export && node gen.tmp.mjs 2>&1 | grep -a '^RC\|Error' ); rm -f packages/export/gen.tmp.mjs
show() { grep -aE -A9 'error TS|^ *FAIL|AssertionError|^ *not ok|^ *✖' "$TMPDIR/$1" | cut -c1-240 | head -${2:-50}; }
ex() { ( cd packages/export && pnpm exec vitest run --maxWorkers=2 "$@" ); }
vw() { VIEWER_TEST_CONCURRENCY=2 TEST_PATTERN='georef|complete-position|map-unit|/i18n/|room-spatial' pnpm --filter @ifc-lite/viewer test; }
t export ex georef step-log.parity merged-georef; t parser bash -c 'cd packages/parser && pnpm exec vitest run --maxWorkers=2 georef map-axis'; t check bash -c 'cd packages/georef-check && pnpm exec vitest run'
t viewer vw
( cd packages/export && t types-export node ../../scripts/typecheck-tests.mjs ) & ( cd apps/viewer && t types-viewer node ../../scripts/typecheck-tests.mjs ) & wait
for n in export parser check viewer types-export types-viewer; do show $n; done
for g in $(sed -n 's/^ *- run: node \(scripts\/check-[a-z0-9-]*\.mjs\)$/\1/p;s/^ *run: node \(scripts\/check-[a-z0-9-]*\.mjs\)$/\1/p;s/^ *node \(scripts\/check-[a-z0-9-]*\.mjs\)$/\1/p' .github/workflows/test.yml | sort -u | grep -v 'semver\|contrast\|browser'); do node $g > "$TMPDIR/g" 2>&1 || { echo "RC 1 guard $g"; tail -5 "$TMPDIR/g" | cut -c1-220; }; done
echo "RC - guards done"
# Without the fix: the new tests have to fail.
git checkout -q $OLD -- packages/export/src/step-georef-target.ts packages/export/src/step-georeferencing.ts packages/export/src/step-georef-property-sets.ts apps/viewer/src/lib/geo apps/viewer/src/store/slices apps/viewer/src/components/viewer/properties/georef-diagnosis-section.tsx
t OLD-export ex step-georef-geographic-target step-georef-property-sets
grep -aE '^ *(FAIL|×)' "$TMPDIR/OLD-export" | sort -u | sed 's/^ */RC - red without: /' | cut -c1-190 | head -14
t OLD-viewer env VIEWER_TEST_CONCURRENCY=2 TEST_PATTERN='georef-position-completion' pnpm --filter @ifc-lite/viewer test
grep -aE '^ *✖ #' "$TMPDIR/OLD-viewer" | sort -u | sed 's/^ */RC - red without: /' | cut -c1-190 | head -6
git checkout -q HEAD -- packages apps
