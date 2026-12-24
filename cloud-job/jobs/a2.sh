#!/bin/bash
# Lane A2: package suites, the touched viewer tests, a red proof per fix, and an older viewer in a new room.
# a2.sh <my commit> <its base> <main commit>. Runs in the built checkout.
MINE=$1; BASE=$2; MAIN=$3; T=${TMPDIR%/}; HERE=$(cd "$(dirname "$0")" && pwd)
git cat-file -e $BASE^{commit} 2>/dev/null || git fetch -q origin $BASE
sum() { grep -aE '^(ℹ|#) (tests|pass|fail) |^ *(Test Files|Tests) ' "$1" | sed "s/$(printf '\033')\[[0-9;]*m//g" | tr -s ' \n' ' '; }
bad() { grep -aE '^ *(not ok|✖|×|FAIL) |AssertionError|^ *Error|error TS' "$1" | cut -c1-170 | awk '!s[$0]++' | head -${2:-6}; }
run() { local n=$1 rc; shift; "$@" > "$T/$n.log" 2>&1; rc=$?; echo "RC $n $rc: $(sum "$T/$n.log")"; [ $rc = 0 ] || bad "$T/$n.log" 12 | sed "s/^/RC $n: /"; }
view() { TEST_PATTERN=$1 VIEWER_TEST_CONCURRENCY=2 pnpm --filter @ifc-lite/viewer test; }
export -f view
run new-tests view '/(ifcx-path-spelling|owner-seed.again|room-export-paths).test'
run new-collab pnpm --filter @ifc-lite/collab exec vitest run test/model-slot.test.ts test/slot-references.test.ts
run new-export pnpm --filter @ifc-lite/export exec vitest run src/ifc5-room-path-prefix.test.ts
# red <name> <packages to build> <files to take back, or sed:file:expression> -- <commands>
back() { git diff $BASE $MINE -- "$@" | git apply -R; }
red() { local n=$1 b=$2 c rc i=0; shift 2
  [ -n "$(git status --porcelain --untracked-files=no)" ] || { echo "MUT $n: NOTHING CHANGED"; return; }
  for p in $b; do pnpm --filter @ifc-lite/$p build > "$T/m.log" 2>&1 || echo "MUT $n: build of $p rc $? $(bad "$T/m.log" 2)"; done
  for c in "$@"; do i=$((i+1)); bash -c "$c" > "$T/m-$n-$i.log" 2>&1; rc=$?
    [ $rc = 0 ] && echo "MUT $n: STILL GREEN: $c" || { echo "MUT $n: red rc $rc: $(sum "$T/m-$n-$i.log") $c"; bad "$T/m-$n-$i.log" 3 | sed "s/^/MUT $n: /"; }; done
  git checkout -q HEAD -- .; for p in $b; do pnpm --filter @ifc-lite/$p build > /dev/null 2>&1; done; }
C='pnpm --filter @ifc-lite/collab exec vitest run'; X='pnpm --filter @ifc-lite/export exec vitest run'
sed -i "s/ && slot.paths !== 'verbatim'//" packages/collab/src/doc/model-slot.ts; red slot-spelling collab "$C test/model-slot.test.ts" "view /ifcx-path-spelling.test"
back packages/export/src/ifc5-export-helpers.ts; red export-prefix export "$X src/ifc5-room-path-prefix.test.ts" "view /ifcx-path-spelling.test"
back apps/viewer/src/lib/collab/room-export-paths.ts; red export-paths "" "view '/(room-export-paths|ifcx-path-spelling).test'"
sed -i '/^  if (model.isIfcx) registerIfcxSeedStore(/d' apps/viewer/src/lib/collab/owner-seed.ts; red share-again "" "view /owner-seed.again.test"
back packages/collab/src/snapshot/slot-ifcx.ts; red slot-references collab "$C test/slot-references.test.ts"
# The three findings of the review: their tests on the sources from before it.
BEFORE=22877b15ceb8d50e47bca110c6a4d6856e60e43f; git cat-file -e $BEFORE^{commit} 2>/dev/null || git fetch -q origin $BEFORE
earlier() { git diff $BEFORE $MINE -- "$@" | git apply -R; }
earlier apps/viewer/src/lib/collab/owner-seed.ts apps/viewer/src/lib/collab/owner-seed-paths.ts apps/viewer/src/lib/collab/entity-paths.ts; red review-added-wall "" "view /owner-seed.again.test"
earlier packages/collab/src; red review-deep-and-names collab "$C test/slot-references.test.ts -t nested" "$C test/slot-references.test.ts -t __proto__"
run green-after view '/(ifcx-path-spelling|owner-seed.again|room-export-paths).test'

run ifcx pnpm --filter @ifc-lite/ifcx test &
run collab pnpm --filter @ifc-lite/collab test & wait
run export pnpm --filter @ifc-lite/export test &
run viewer view '/lib/collab/|/components/viewer/collab|[Ii]fcx' & wait

N=$PWD; O=$T/older; git worktree add -q --detach "$O" $MAIN && cd "$O" && { env CI=true pnpm install --frozen-lockfile --prefer-offline --reporter=append-only
  for p in wasm tiles3d; do for d in "$N"/packages/$p/pkg*; do [ -d "$d" ] && cp -rn "$d" packages/$p/; done; done
  pnpm exec turbo run build --filter=@ifc-lite/{collab,export,parser,mutations} --concurrency=4 --output-logs=errors-only; } > "$T/older.log" 2>&1
echo "RC older-build $?: main $(git rev-parse HEAD), knows the entry: $(grep -c "'verbatim'" packages/collab/dist/doc/model-slot.js)"
cd "$N"; node "$HERE/a2-older.mjs" "$N" "$O" 2>&1 | fold -w 175 | sed 's/^/RC older: /'
echo "RESULT tracked changes: $(git status --short --untracked-files=no | wc -l)"
