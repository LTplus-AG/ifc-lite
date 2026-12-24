BASE=${TIP}~1; OLD="apps/viewer/src/lib apps/viewer/src/store apps/viewer/src/sdk apps/viewer/src/components"
. "$HERE/jobs/a4-common.sh"
V="node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=4 --test-reporter=tap"
T=src/lib/collab/room-joiner-adds.test.ts
sum() { grep -aE '^# (tests|pass|fail)' $TMPDIR/$1 | tr '\n' ' '; echo; }
cd apps/viewer
rc new $V $T; sum new
rc near $V $(find src/lib/collab src/store/slices src/test src/sdk src/lib/lists src/lib/charts src/lib/search src/lib/rooms -name '*.test.ts' | grep -v room-joiner-adds); sum near
cd ../..
for p in create data collab; do rc package-$p pnpm --filter @ifc-lite/$p test; done
gates
takeback
cd apps/viewer; rc old-code-must-fail $V $T; sum old-code-must-fail; grep -aE "^ *error: " $TMPDIR/old-code-must-fail | sort | uniq -c | cut -c1-160 | head -4 | sed 's/^/OLD /'
for f in new near; do grep -aE -A14 '^ *not ok ' $TMPDIR/$f | grep -aE 'not ok|error:|location|expected|actual|room-|src/' | cut -c1-230 | head -60; done
for p in create data collab; do grep -aE 'FAIL|AssertionError|Tests ' $TMPDIR/package-$p | cut -c1-230 | head -8; done
