bash -c '
C() { grep -aE "^(#|ℹ) (tests|pass|fail|cancelled|skipped) " /tmp/$1.log | tr "\n" " "; }
pnpm --filter @ifc-lite/renderer test > /tmp/r.log 2>&1; rc=$?; echo "RC renderer suite $rc $(C r)"; [ $rc = 0 ] || grep -aE -A14 "^ *(not ok|✖) " /tmp/r.log | head -60
cd apps/viewer; U=src/lib/unbounded; I=src/hooks/ingest; B=src/components/viewer/UnboundedStreamingBanner.tsx; G=$U/unbounded-readonly-guardrails.test.tsx
T() { n=$1; shift; node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-concurrency=2 --test-timeout=180000 --test-reporter=tap "$@" > /tmp/$n.log 2>&1; }
T v $I/unboundedIfcLoad.test.ts $U/unbounded-data-store.test.ts $U/unbounded-framed-tiles.test.ts $U/unbounded-missing-tiles.test.ts $G $U/unbounded-tile-room.test.ts; v=$?; echo "RC touched viewer tests $v $(C v)"; [ $v = 0 ] || grep -aE -A14 "^ *not ok " /tmp/v.log | head -60
t() { n=$1; shift; T $n "$@"; echo "MUT $n: exit=$? $(C $n) red=[$(grep -aE "^ *not ok " /tmp/$n.log | cut -c1-90 | head -4 | tr "\n" "|")]"; }
t control-loader --test-name-pattern="#14618" $I/unboundedIfcLoad.test.ts
t control-banner $G
sed -i "/streamingPartsMissing: missing/d" $I/unboundedIfcLoad.ts; sed -i "s/{partsMissing && (/{false \&\& (/" $B
echo "MUT files-changed: $(git diff --numstat | tr "\n\t" "; ")"
t nofix-loader --test-name-pattern="#14618" $I/unboundedIfcLoad.test.ts
t nofix-banner $G
git checkout -q -- src; [ $rc = 0 ] && [ $v = 0 ]'
