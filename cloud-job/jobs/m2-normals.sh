B=4ac5bb01bda6775d398ff47dfcc04359cc479e68
O="$TMPDIR/o"; mkdir -p "$O"
rt(){ n=$1; shift; (cd packages/renderer && pnpm exec tsx --test --test-reporter=tap "$@") > "$O/$n" 2>&1; echo "RESULT $n exit=$?"; grep -aE "^# (tests|pass|fail|cancelled|skipped) " "$O/$n"; grep -aE "^ *not ok " "$O/$n" | cut -c1-170 | head -25; grep -aE "# SKIP" "$O/$n" | cut -c1-150 | head; }
vt(){ n=$1; shift; (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-reporter=tap --test-concurrency=2 "$@") > "$O/$n" 2>&1; echo "RESULT $n exit=$?"; grep -aE "^# (tests|pass|fail|cancelled|skipped) " "$O/$n"; grep -aE "^ *not ok " "$O/$n" | cut -c1-170 | head -25; }
git cat-file -e "$B^{commit}" 2>/dev/null || git fetch -q origin "$B"
R=$(git diff --name-only --diff-filter=AM "$B" HEAD -- packages/renderer/src | grep "\.test\.ts$" | sed "s#^packages/renderer/##")
V="src/hooks/ingest/federationAlign.test.ts src/lib/photoreal/photoreal-adapters.test.ts src/store/slices/mutationSlice.collab-gate.test.ts src/components/viewer/overlay-palette-tokens.test.tsx"
rt renderer-suite src/*.test.ts
[ -z "$V" ] || vt viewer-touched $V
node scripts/check-api-surface.mjs > "$O/api" 2>&1; echo "RESULT api-surface exit=$?"; tail -3 "$O/api"
git diff --name-only --diff-filter=MD "$B" HEAD -- packages/renderer/src apps/viewer/src | grep -v "\.test\." | while read -r f; do git checkout -q "$B" -- "$f"; done
echo "NOW WITH THE OLD CODE (failures expected)"
rt renderer-without-fix $R
[ -z "$V" ] || vt viewer-without-fix $V