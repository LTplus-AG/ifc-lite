#!/bin/bash
# Runs the tests of each commit with its fix, then with only its production code taken back.
# Start it after cloud-run.sh has built ~/job/repo. Result: ~/proof/summary.txt
set -u
export PATH="$HOME/job/tools/node_modules/.bin:$PATH"; P=$HOME/proof; rm -rf "$P"; mkdir -p "$P"; cd "$HOME/job/repo" || exit 1
run() { (cd apps/viewer && timeout 400 node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "${@:2}") > "$P/$1.tap" 2>&1; local rc=$?
  echo "$1 exit=$rc $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$P/$1.tap" | tr '\n' ' ')" >> "$P/summary.txt"; }
proof() { # base, head, tests: the tests of head with its code, then with the production code of base
  local b=$1 c=$2 n=$3; shift 3
  git checkout -q -f --detach "$c" || { echo "$n no checkout" >> "$P/summary.txt"; return; }
  run "$n-with" "$@"
  git diff --binary "$b" "$c" -- apps/viewer/src ':!*.test.ts' ':!*.test.tsx' ':!apps/viewer/src/test' > "$P/prod.diff"
  git apply -R "$P/prod.diff" || { echo "$n not taken back" >> "$P/summary.txt"; return; }
  run "$n-without" "$@"
  grep -aE '^ *not ok ' "$P/$n-without.tap" | cut -c1-150 | head -30 >> "$P/summary.txt"
  grep -aE "^ *error: " "$P/$n-without.tap" | sort | uniq -c | sort -rn | cut -c1-200 | head -5 >> "$P/summary.txt"
  git checkout -q -f . && git clean -fdq apps/viewer/src
}
M=4ac5bb01bda6775d398ff47dfcc04359cc479e68
V=src/components/viewer H=src/hooks U=src/lib/unbounded
proof $M 6a85ded30bcea97c5894f064bc9413f0c3575f26 14639 $H/reopenRendererWait.test.tsx
proof c64a7855078d03bce9f96226567563067fe11b83 6a85ded30bcea97c5894f064bc9413f0c3575f26 14639-damaged $H/reopenRendererWait.test.tsx
proof 6a85ded30bcea97c5894f064bc9413f0c3575f26 63a2fd2bb6d9537a7af211a978283dccd0509560 14598 $V/useGeometryStreaming.lateRenderer.test.tsx
proof 63a2fd2bb6d9537a7af211a978283dccd0509560 0c985d03eff98e69fc58ca1453deef66190a1b22 14645 $H/useIfcLoader.pointCloudRendererWait.test.tsx $H/useIfcLoader.gaussianColdMount.test.tsx
proof 0c985d03eff98e69fc58ca1453deef66190a1b22 e20464e1cdbb05d07515802769e073b62eebef86 14598-hung $V/useGeometryStreaming.lateRenderer.test.tsx
proof $M 8e850db61d619c0815f9ca17a1a616246ab70a52 14592-14647 $H/sceneSnapshotLoad.supply.test.ts $H/useIfcFederation.cachedOffset.test.tsx $H/useIfcFederation.sharedOffset.test.tsx $H/useIfcLoader.fallbackStreaming.test.tsx
proof $M 20b17e4ace652e5cc22963686a941303c28610ad 14767 $U/opfs-folder-cleanup.test.ts $U/opfs-storage-worker.test.ts $U/unbounded-data-store.test.ts
proof 20b17e4ace652e5cc22963686a941303c28610ad bdb4b13d9577c09679615ccd979d4d10890e2ff6 14653 $U/opfs-storage-replacement.test.ts $H/ingest/unboundedIfcLoad.test.ts $U/opfs-storage-worker.test.ts
proof 59b5107d7c67c5491fb22cad508494e4029d7f51 bdb4b13d9577c09679615ccd979d4d10890e2ff6 14653-hidden $U/opfs-storage-replacement.test.ts
# Each head that lands on its own: viewer types with tests, and lint.
for c in 6a85ded30bcea97c5894f064bc9413f0c3575f26 e20464e1cdbb05d07515802769e073b62eebef86 8e850db61d619c0815f9ca17a1a616246ab70a52 20b17e4ace652e5cc22963686a941303c28610ad bdb4b13d9577c09679615ccd979d4d10890e2ff6; do
  git checkout -q -f --detach $c
  for w in "types:pnpm --filter @ifc-lite/viewer run typecheck" "lint:pnpm lint"; do
    timeout 900 bash -c "${w#*:}" > "$P/check.log" 2>&1 < /dev/null; rc=$?; echo "${c:0:8} ${w%%:*} exit=$rc" >> "$P/summary.txt"
    [ $rc = 0 ] || grep -v warning "$P/check.log" | tail -25 | cut -c1-300 >> "$P/summary.txt"
  done
done
touch "$P/done"
