#!/bin/bash
# Lane M4, first PR: touched tests, types, lint, and each new test on the old code ("must-fail").
L=$TMPDIR/m4; mkdir -p "$L"; NEW=$(git rev-parse HEAD); MAIN=4ac5bb01bda6775d398ff47dfcc04359cc479e68; PREV=5bcc9fbc3f0ca3262a1ee24b4e89488ed1290570
for c in $MAIN $PREV; do git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q origin "$c"; done
r() { local n=$1 rc s=$SECONDS; shift; "$@" > "$L/$n.log" 2>&1; rc=$?; echo "RESULT $n exit=$rc $((SECONDS-s)) s"
  sed -E 's/\x1b\[[0-9;]*m//g' "$L/$n.log" > "$L/$n.txt"; grep -aE '^ *(Test Files|Tests) +[0-9]|^. (tests|pass|fail|skipped) [0-9]+$|^test result|did not finish within' "$L/$n.txt" | sort -u | head -6
  case $n in must-fail*) grep -aE '^ *not ok|^ *(×|FAIL) |AssertionError|panicked|^host #|^ERROR|exceeded 20' "$L/$n.txt" | cut -c1-200 | sort -u | head -8;; *) [ $rc = 0 ] || tail -50 "$L/$n.txt" | cut -c1-240;; esac; }
vt() { (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$@"); }
put() { git checkout -q "$1" -- "$2"; }
back() { git checkout -q "$NEW" -- .; git status --short | grep -v '^??' | head -3; }
B=src/lib/boot-self-heal.test.ts; EMB=src/hooks/useIfcLoader.embedMissingFile.test.tsx; N=packages/mcp/src/tools/bcf-publication-native.test.ts
r viewer-touched vt $B $EMB src/lib/wasm-skew-noise.page-stays.test.tsx src/lib/missing-file.test.tsx src/lib/analytics.test.ts src/hooks/ingest/loadFailureReport.test.ts src/lib/chunk-version-skew.test.ts
r embed pnpm --filter @ifc-lite/viewer-embed test
r types-viewer pnpm --filter @ifc-lite/viewer run typecheck
r types-embed pnpm --filter @ifc-lite/viewer-embed run typecheck
r lint pnpm lint
r tiles3d pnpm --filter @ifc-lite/tiles3d test
r scripts node --test scripts/prebuilt-context-wasm.test.mjs scripts/fetch-prebuilt-wasm.test.mjs scripts/ci-wasm-cache-context.test.mjs scripts/ci-wasm-cache.test.mjs scripts/viewer-test-shards.test.mjs scripts/check-ci-path-coverage.test.mjs
put $PREV apps/viewer/index.html; r must-fail-14900 vt $B; back
put $PREV apps/viewer-embed/src/bridge/loadModel.ts; r must-fail-14899 vt $EMB; back
awk '/^it\(.#14794/{f=1} f{print} f&&/^}, 30_000\);/{exit}' $N > "$L/hang.ts"
put $MAIN $N; put $MAIN packages/mcp/src/test/bcf-publication-worker-path.ts; cat "$L/hang.ts" >> $N
r must-fail-14794 pnpm --filter @ifc-lite/mcp exec vitest run src/tools/bcf-publication-native.test.ts -t '#14794'; back
r mcp-full pnpm --filter @ifc-lite/mcp test
touch "$L/load"; for i in $(seq $((2*$(nproc)))); do (while [ -f "$L/load" ]; do node -e 'let x=0;for(let i=0;i<3e9;i++)x+=i'; done) & done
for i in 1 2 3; do r native-under-load-$i pnpm --filter @ifc-lite/mcp exec vitest run src/tools/bcf-publication-native.test.ts; echo "load $(cut -d' ' -f1 /proc/loadavg) on $(nproc) cores"; done
rm "$L/load"; wait
G=rust/geometry/tests/manifests/watertightness_census_heavy.tsv; ct() { cargo test -q -p ifc-lite-geometry --test triangulation_invariance the_heavy_golden_keeps; }
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_DEBUG=0
r golden ct
sed -i -E '/ISSUE_068/s/22344874$/20344874/' $G; git diff --stat -- $G | tail -1; r must-fail-14758-volume ct; back
exit 0
