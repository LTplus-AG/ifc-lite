# Two commits: TIP~1 is #14972 (merge), TIP is the groups of a split piece.
BASE=${TIP}~1; OLD="packages/create/src/in-store/room-store.ts packages/create/src/in-store/element-split.ts"
. "$HERE/jobs/a4-common.sh"
S=packages/create/src/in-store
for p in create sdk; do rc package-$p pnpm --filter @ifc-lite/$p test; done
cd apps/viewer; rc viewer-rooms node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=4 --test-reporter=tap $(grep -rlE 'rooms/|RoomLayout|room-layout|splitWall|splitSlab|splitLinear|splitElement' src --include=*.test.ts --include=*.test.tsx); grep -aE '^# (tests|pass|fail)' $TMPDIR/viewer-rooms; cd ../..
gates
takeback
rc old-split-must-fail pnpm --filter @ifc-lite/create exec vitest run src/in-store/split-memberships.test.ts; grep -aE 'Tests |AssertionError' $TMPDIR/old-split-must-fail | sort | uniq -c | cut -c1-200 | head -12 | sed 's/^/OLD-SPLIT /'
BASE=${TIP}~2 TIP=${TIP}~1; OLD="$S/room-store.ts"; takeback
rc old-merge-must-fail pnpm --filter @ifc-lite/create exec vitest run src/in-store/room-merge-relations-14972.test.ts; grep -aE 'Tests |AssertionError' $TMPDIR/old-merge-must-fail | sort | uniq -c | cut -c1-200 | head -8 | sed 's/^/OLD-MERGE /'
for p in create sdk; do grep -aE 'FAIL|AssertionError|Tests ' $TMPDIR/package-$p | cut -c1-230 | head -12; done
grep -aE -A10 '^ *not ok ' $TMPDIR/viewer-rooms | cut -c1-230 | head -40
