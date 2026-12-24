# 14932: lint, types, every test the change can reach, then each deliberate break. Runs in the repo root on Linux, packages are built.
T() { ( cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=2 --test-reporter=tap "$@" ) > "$TMPDIR/t.log" 2>&1; local rc=$?; echo "exit=$rc $(grep -E '^# (tests|pass|fail|skipped) ' "$TMPDIR/t.log" | tr '\n' ' ')"; grep -E '^ *not ok ' "$TMPDIR/t.log" | cut -c1-150 | head -${N:-6}; }
BASE=420d8abd5c94516364a37326ff84eb750e7a3e98; git cat-file -e $BASE^{commit} 2>/dev/null || git fetch -q --depth=1 origin $BASE
V=apps/viewer/src; D=src/components/viewer/prepare-daylight.reopened.test.tsx
echo "RESULT lint $(pnpm lint > "$TMPDIR/li.log" 2>&1; echo exit=$?)"; grep -iE "error|✖|fail" "$TMPDIR/li.log" | cut -c1-200 | head -8
echo "RESULT types $(cd apps/viewer && node ../../scripts/tsc7.mjs --noEmit > "$TMPDIR/ty.log" 2>&1; echo exit=$?)"; grep 'error TS' "$TMPDIR/ty.log" | cut -c1-200 | head -20
echo "RESULT new $(N=20 T $D)"; grep -E "^ +(error|expected|actual|message): " "$TMPDIR/t.log" | cut -c1-220 | head -24
L=$(cd apps/viewer && { grep -rlE 'reopened-model-fixture|stored-flat-meshes' --include='*.test.ts' --include='*.test.tsx' src; ls src/lib/photoreal/*.test.* src/components/viewer/daylight*.test.* src/i18n/*catalogue*.test.* src/i18n/german-glossary.test.ts; } | sort -u | grep -v "^$D")
echo "RESULT files $(echo "$L" | wc -l)"; echo "RESULT others $(N=30 T $L)"
# breaks: each must be red
O() { for f in "$@"; do git show $BASE:$V/$f > $V/$f; done; echo "MUT old $1: $(N=20 T $D)"; git checkout -q HEAD -- $V; }
O components/viewer/prepare-daylight.ts components/viewer/useDaylight.ts
O lib/photoreal/photoreal-scene-sync.ts
M() { sed -i "$3" $V/$2; git diff --quiet && echo "MUT $1 NOT APPLIED"; echo "MUT $1: $(N=3 T $D)"; git checkout -q HEAD -- $V; }
S=lib/photoreal/photoreal-stored-shapes.ts P=components/viewer/prepare-daylight.ts Y=lib/photoreal/photoreal-scene-sync.ts
M place $S 's/yield scene.placeAppearanceSource(mesh)/yield mesh/'
M hidden $S 's/if (!hidden\.has(piece\.modelIndex ?? 0)) yield/yield/'
M twice $S 's/if (inMemory\.has(mesh) .*continue;.*//'
M complete $S 's/^ *assertModelShapesComplete(.*//'
M limit $P 's/ && triangles <= MAX_TRIANGLES//'
M elements $P 's/ && ids\.size <= MAX_ELEMENTS//'
M told $P 's/if (job\.told?\.has(refusal)) return;//'
M reread $Y 's/if (traced \&\& this.*return null;//'
M hide $Y 's/ || isStoredPhotorealEntity(id)//'
echo "RESULT clean $(git status --short | wc -l)"
