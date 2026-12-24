V="node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=4 --test-reporter=tap"
T=src/lib/collab/room-joiner-adds.test.ts
(cd apps/viewer; $V $T > $TMPDIR/new 2>&1; echo "RC new $?"; grep -aE '^# (tests|pass|fail)' $TMPDIR/new)
(cd apps/viewer; $V $(find src/lib/collab src/store/slices src/test src/sdk src/lib/lists src/lib/charts src/lib/search -name '*.test.ts' | grep -v room-joiner-adds) > $TMPDIR/near 2>&1; echo "RC near $?"; grep -aE '^# (tests|pass|fail)' $TMPDIR/near)
for p in create data collab; do pnpm --filter @ifc-lite/$p test > $TMPDIR/p-$p 2>&1; echo "RC package $p $?"; done
pnpm --filter @ifc-lite/viewer typecheck > $TMPDIR/ty 2>&1; echo "RC types $?"
node scripts/typecheck-tests.mjs --all > $TMPDIR/tt 2>&1; echo "RC testtypes $?"
node scripts/check-api-surface.mjs > $TMPDIR/api 2>&1; echo "RC api $?"; tail -8 $TMPDIR/api
git cat-file -e HEAD~1 2>/dev/null || git fetch -q --deepen=5 origin $(git rev-parse HEAD)
git checkout -q HEAD~1 -- apps/viewer/src/lib apps/viewer/src/store apps/viewer/src/sdk apps/viewer/src/components
(cd apps/viewer; $V $T > $TMPDIR/red 2>&1; echo "RC old-code (must fail) $?"; grep -aE '^# (tests|pass|fail)' $TMPDIR/red; grep -aE "^ *error: " $TMPDIR/red | sort | uniq -c | cut -c1-160 | head -4 | sed 's/^/OLD /')
git checkout -q HEAD -- apps/viewer/src
grep -ahE 'error TS' $TMPDIR/ty $TMPDIR/tt | cut -c1-260 | head -20
for f in new near; do grep -aE -A14 '^ *not ok ' $TMPDIR/$f | grep -aE 'not ok|error:|location|expected|actual|room-|src/' | cut -c1-230 | head -60; done
for p in create data collab; do grep -aE 'FAIL|AssertionError|Tests ' $TMPDIR/p-$p | head -8; done
