#!/bin/bash
# Lane A1, IFCX export (#14901, #14805): the tests of the touched area, then the new tests with the source of the base.
# Each "RC <name> <code>" line is one suite. Expected: 0 for green-*, not 0 for red-*.
set -u
BASE=c97f51ea7a9a83825ada58613e27532b18c1b4fe
ROOT=$PWD; L=$HOME/a1; mkdir -p "$L"
git cat-file -e "$BASE^{commit}" 2>/dev/null || git fetch -q origin "$BASE" || { echo "RC base-missing 1"; exit 1; }
viewer() { local n=$1 p=$2; ( cd apps/viewer && files=$(find src -name '*.test.ts' -o -name '*.test.tsx' | grep -E "$p" | sort) &&
  node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=300000 --test-concurrency=2 --test-reporter=tap $files ) > "$L/$n" 2>&1
  local rc=$?; echo "RC $n $rc $(grep -E '^# (tests|pass|fail|cancelled|skipped) ' "$L/$n" | tr '\n' ' ')"; }
pkg() { local n=$1 d=$2; shift 2; ( cd "packages/$d" && "$@" ) > "$L/$n" 2>&1
  local rc=$?; echo "RC $n $rc $(sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/$n" | grep -E '^# (tests|pass|fail|skipped) |^ *Tests ' | tr -s ' ' | tr '\n' ' ')"; }
fails() { sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/$1" | grep -E '^ *not ok |^ *(FAIL|×) ' | cut -c1-170 | awk '!s[$0]++' | head -"$2"; }

viewer green-viewer 'ExportDialog|ExportChangesButton|export-changes|ifcx|opfsReopen|room-spatial-context|unbounded-readonly|changed-model-export|model-changes|georef|src/i18n/'
fails green-viewer 30
pkg green-export export npx vitest run --testTimeout 60000 src/ifc5 src/ifcx src/ifc4-ifcx src/historical-properties-step; fails green-export 10
pkg green-ifcx ifcx npx tsx --test --test-reporter=tap src/*.test.ts src/param/*.test.ts; fails green-ifcx 10
pkg green-cli cli npx vitest run --testTimeout 60000 src/commands/convert.test.ts; fails green-cli 10
pkg green-parser parser npx vitest run --testTimeout 60000 test/georef src/georef; fails green-parser 10

echo "--- source of the base, tests of the commit"
git diff --name-only --diff-filter=MD "$BASE" HEAD -- packages apps | grep -E '/src/' | grep -vE '\.test\.tsx?$' | xargs git checkout -q "$BASE" --
git diff --name-only --diff-filter=A "$BASE" HEAD -- packages apps | grep -E '/src/' | grep -vE '\.test\.tsx?$' | xargs rm -f
for p in parser ifcx export cli; do ( cd packages/$p && npx tsc ) > "$L/build-$p" 2>&1; echo "build of the base source in $p: exit $? (type errors in the new tests are expected)"; done
( cd packages/parser && node ../../scripts/rewrite-worker-urls.mjs dist ) >> "$L/build-parser" 2>&1
pkg red-export export npx vitest run --testTimeout 60000 src/ifc5-mesh-pieces src/ifc5-georeference; fails red-export 4
pkg red-ifcx ifcx npx tsx --test --test-reporter=tap src/georeference.test.ts; fails red-ifcx 3
pkg red-cli cli npx vitest run --testTimeout 60000 src/commands/convert.test.ts; fails red-cli 3
pkg red-parser parser npx vitest run --testTimeout 60000 test/georef-unstated; fails red-parser 3
viewer red-viewer 'ExportChangesButton.ifcx-georef|ExportDialog.ifcx-georef|export-changes-only-ifcx|opfsReopen.exports|room-spatial-context'; fails red-viewer 12
cd "$ROOT"; git diff --stat HEAD | tail -1
