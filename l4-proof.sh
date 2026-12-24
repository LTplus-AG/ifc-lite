#!/bin/bash
# Runs the tests of each commit with its fix, then with only its production code taken back.
# Start it after cloud-run.sh has built ~/job/repo. Result: ~/proof/summary.txt
set -u
export PATH="$HOME/job/tools/node_modules/.bin:$PATH"; P=$HOME/proof; rm -rf "$P"; mkdir -p "$P"; cd "$HOME/job/repo" || exit 1
run() { (cd apps/viewer && timeout 400 node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "${@:2}") > "$P/$1.tap" 2>&1; local rc=$?
  echo "$1 exit=$rc $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$P/$1.tap" | tr '\n' ' ')" >> "$P/summary.txt"; }
proof() { local c=$1; shift
  git checkout -q -f --detach "$c" || { echo "$c no checkout" >> "$P/summary.txt"; return; }
  run "${c:0:8}-with" "$@"
  git diff "$c^" "$c" -- apps/viewer/src ':!*.test.ts' ':!*.test.tsx' ':!apps/viewer/src/test' > "$P/prod.diff"
  git apply -R "$P/prod.diff" || { echo "$c not taken back" >> "$P/summary.txt"; return; }
  run "${c:0:8}-without" "$@"
  grep -aE '^ *not ok ' "$P/${c:0:8}-without.tap" | cut -c1-150 | head -24 >> "$P/summary.txt"
  grep -aE "^ *error: " "$P/${c:0:8}-without.tap" | sort | uniq -c | sort -rn | cut -c1-200 | head -4 >> "$P/summary.txt"
  git checkout -q -f .
}
proof 5b447db9755609220950b81f0a5ffba4b4b272e5 src/components/viewer/useGeometryStreaming.lateRenderer.test.tsx
proof caead962533d39b79b86a8204b7aa9de1325fc63 src/hooks/useIfcLoader.pointCloudRendererWait.test.tsx src/hooks/useIfcLoader.gaussianColdMount.test.tsx
proof cc9b032e4a6246cfc8a833d5b1521d27a17da138 src/hooks/reopenRendererWait.test.tsx
proof 59b5107d7c67c5491fb22cad508494e4029d7f51 src/lib/unbounded/opfs-storage-replacement.test.ts src/hooks/ingest/unboundedIfcLoad.test.ts src/lib/unbounded/opfs-storage-worker.test.ts
touch "$P/done"
