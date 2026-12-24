# 14711: tests of the change, then each deliberate break. Runs in the repo root on Linux, packages are built.
T() { ( cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-concurrency=2 --test-reporter=tap "$@" ) > "$TMPDIR/t.log" 2>&1; local rc=$?; echo "exit=$rc $(grep -E '^# (tests|pass|fail|skipped) ' "$TMPDIR/t.log" | tr '\n' ' ')"; grep -E '^ *not ok ' "$TMPDIR/t.log" | cut -c1-170 | head -${N:-6}; }
BASE=9c43345ce736cc8594615e011fb67baedca62c7d; git cat-file -e $BASE^{commit} 2>/dev/null || git fetch -q --depth=1 origin $BASE
echo "RESULT lint $(pnpm lint > "$TMPDIR/li.log" 2>&1; echo exit=$?)"; grep -iE "error|✖|fail" "$TMPDIR/li.log" | cut -c1-200 | head -8
echo "RESULT types $(cd apps/viewer && node ../../scripts/tsc7.mjs --noEmit > "$TMPDIR/ty.log" 2>&1; echo exit=$?)"; grep 'error TS' "$TMPDIR/ty.log" | cut -c1-200 | head -10
cd apps/viewer; ALL=$(ls src/hooks/{sceneSnapshot*,opfsReopen*,useIfcLoader.snapshot*,useIfcCache.staleness}.test.ts* src/hooks/ingest/{federationRtcRebase,loadFailureReport}.test.ts* src/lib/geometry-backing/*.test.ts* src/lib/model-placement/spatial-index.test.ts* src/store/{settled-geometry,instancedShardQueue}.test.ts* src/components/viewer/earlyGeometryScout.camera.test.tsx); cd ../..
echo "RESULT tests $(N=15 T $ALL)"; grep -B2 -A25 -E '^ *not ok ' "$TMPDIR/t.log" | cut -c1-200 | head -60
S=src/hooks/sceneSnapshotLoad.supply.test.ts; F=src/hooks/useIfcLoader.snapshotFallback.test.tsx
V=apps/viewer/src; L=hooks/sceneSnapshotLoad.ts; P=lib/geometry-backing/pre-tap-supply.ts; B=lib/geometry-backing/store-backing-tap.ts
# M name file sed tests: every one must be red
M() { sed -i "$3" $V/$2; if git diff --quiet; then echo "MUT $1: NOT APPLIED"; else echo "MUT $1: $(N=4 T $4)"; fi; git checkout -q HEAD -- apps; }
M abandon-keeps-count $L '/^  withdrawAdoptedShards(adopted);$/d' "$S $F"
M requeue-keeps-count $L '/^    withdrawAdoptedShards(adopted); /d' $S
M kept-scene-withdrawn $L 's/adopted.uploaded = undefined; attest/attest/' $S
M not-bound-to-own-parts $L 's/(uploaded.modelId, uploaded.revision)/(uploaded.modelId)/' $S
M attest-after-withdrawal $L '/; \/\/ last: nothing/d; s/^        if (shardsUploaded) unattest/        noteInstancedShardsWithdrawn(modelId);\n&/' $S
M tap-not-told $B '/followWithdrawals/d' "$S $F"
M loss-not-undone $P '/emptied(modelId);$/d' $S
M withdrawn-before-tap-is-lost $P 's/if (instancedShardsSince(id, 0)) //' $S
M old-events-hide-a-miss $P 's/\.filter((at) => at > revision)//' $S
for f in $L $P $B lib/geometry-backing/store-backing-tap-model.ts store/instancedShardModels.ts; do git show $BASE:$V/$f > $V/$f; done; echo "MUT all-back: $(N=20 T $S $F)"; git checkout -q HEAD -- apps
echo "RESULT clean $(git status --short | wc -l)"
