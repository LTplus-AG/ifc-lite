# 14787: types, every test the change can reach, then each deliberate break. Runs in the repo root on Linux, packages are built.
T() { ( cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=2 --test-reporter=tap "$@" ) > "$TMPDIR/t.log" 2>&1; local rc=$?; echo "exit=$rc $(grep -E '^# (tests|pass|fail|skipped) ' "$TMPDIR/t.log" | tr '\n' ' ')"; grep -E '^ *not ok ' "$TMPDIR/t.log" | cut -c1-150 | head -${N:-6}; }
BASE=532bfe340be1f59fb346d69af7f1d705ff427516; OLD=4db85f1b04a7b424ff5b45b7a36822c355d53eed
for c in $BASE $OLD; do git cat-file -e $c^{commit} 2>/dev/null || git fetch -q --depth=1 origin $c; done
V=apps/viewer/src
echo "RESULT lint $(pnpm lint > "$TMPDIR/li.log" 2>&1; echo exit=$?)"; grep -iE "error|✖|fail" "$TMPDIR/li.log" | cut -c1-200 | head -8
echo "RESULT types $(cd apps/viewer && node ../../scripts/tsc7.mjs --noEmit > "$TMPDIR/ty.log" 2>&1; echo exit=$?)"; grep 'error TS' "$TMPDIR/ty.log" | cut -c1-200 | head -40
L=$(cd apps/viewer && { grep -rlE 'reopened-model-fixture|modelPlacement|realign|convergeFed|stored-?[fF]lat|opfsReopen|savedFrames' --include='*.test.ts' --include='*.test.tsx' src; ls src/lib/clash/*.test.* src/lib/collab/room*.test.* src/lib/solar-analysis/*.test.* src/lib/geo/cesium*.test.* src/hooks/useIfcFederation*.test.* src/lib/same-opening.test.ts src/hooks/ids/*.test.* src/lib/export/report/*.test.* src/sdk/adapters/*.test.* src/lib/geometry-backing/*.test.* src/lib/model-placement/*.test.* src/components/viewer/reposition/*.test.* src/lib/agent-tools/operations/*.test.*; } | sort -u)
echo "RESULT files $(echo "$L" | wc -l)"
echo "$L" | split -n l/4 - "$TMPDIR/part."
for p in "$TMPDIR"/part.*; do echo "RESULT tests ${p##*.} $(N=40 T $(cat "$p"))"; done
echo "RESULT renderer $(cd packages/renderer && npx vitest run src/scene-snapshot 2>&1 | grep -E 'FAIL|Tests|Test Files' | cut -c1-160 | head -12)"
echo "RESULT sizes $(node scripts/check-module-size.mjs 2>&1 | tail -1 | cut -c1-160)"
# breaks: each must be red
P=src/components/viewer/useModelPlacementPersistence.reopened.test.tsx F=src/hooks/useIfcFederation.reopened.test.tsx
M() { local n=$1 f=$2 e=$3; shift 3; sed -i "$e" $V/$f; git diff --quiet && echo "MUT $n NOT APPLIED"; echo "MUT $n: $(N=3 T "$@")"; git checkout -q HEAD -- $V; }
M unapplied lib/model-placement/persistence.ts 's/!unapplied\.has(id)/true/' $P
M converge hooks/ingest/federationRtcRebase.ts 's/if (!anchor) return \[\];/return [];/' $F
O() { local f=$1; shift; git show $OLD:$V/$f > $V/$f; echo "MUT old $f: $(N=3 T "$@")"; git checkout -q HEAD -- $V; }
O components/viewer/reposition/useTwoPointAlign.ts src/components/viewer/reposition/placement-commit.test.tsx
O lib/geometry-backing/stored-model-residency.ts src/hooks/opfsReopen.turn.test.ts $F src/components/viewer/reposition/placement-commit.test.tsx
O components/viewer/useModelPlacementPersistence.ts $P src/components/viewer/useModelPlacementPersistence.test.tsx
M unread lib/geometry-backing/stored-model-residency.ts 's/if (!stored \&\& !waiting/if (!waiting/' src/hooks/opfsReopen.exports.test.ts src/hooks/opfsReopen.refusal.test.ts src/hooks/opfsReopen.moved.test.ts
git show $BASE:$V/components/viewer/useModelPlacementPersistence.ts > $V/components/viewer/useModelPlacementPersistence.ts; echo "MUT base hook: $(N=9 T --test-name-pattern='gives way|of its own gets' $P $F)"; git checkout -q HEAD -- $V
echo "RESULT clean $(git status --short | wc -l)"
