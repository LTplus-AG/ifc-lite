#!/bin/bash
# Test job for #14841 (3908027cb8): tests of the touched packages, types, API surface, and the proof that the new tests fail without the fix.
set -u
BASE=41e2c3e49ad4acf3c0f77ea9f59822632e1d8b77
L=$(mktemp -d); ROOT=$PWD
strip() { sed -E "s/$(printf '\033')\[[0-9;]*[A-Za-z]//g" "$1"; }
job() { local n=$1 rc; shift; "$@" > "$L/$n.log" 2>&1; rc=$?
  echo "RC $n $rc $(strip "$L/$n.log" | grep -aE '^ *(Test Files|Tests) +[0-9]|^. (tests|pass|fail|skipped) [0-9]+$' | tr -s ' ' | tr '\n' ' ')"
  [ $rc = 0 ] || strip "$L/$n.log" | grep -aE '^ *(FAIL|×|not ok|✖) |error TS|AssertionError' | awk '!s[$0]++' | cut -c1-220 | head -20; }
pkg() { pnpm --filter "@ifc-lite/$1" exec vitest run "${@:2}"; }
viewer() { (cd "$ROOT/apps/viewer" && TEST_PATTERN="$1" pnpm test); }
job mutations pkg mutations &
job export pkg export &
wait
job create pkg create &
job viewer viewer 'same-joined-names|Bsdd|useSelectedEntityData|useSearchFilterRowActions|slices/mutation' &
job rules pkg rules &
wait
job types pnpm typecheck
job api-surface pnpm check:api-surface
# Red proof: the sources of the base with the tests of the commit.
git cat-file -e "$BASE^{commit}" 2>/dev/null || git fetch -q origin "$BASE" || { echo "STOPPED base not found"; exit 1; }
old() { git diff --name-only --diff-filter=MD "$BASE" HEAD -- "$@" | grep -E '\.tsx?$' | grep -vE '\.test\.tsx?$' | xargs git checkout -q "$BASE" --; }
old packages/mutations/src packages/create/src packages/rules/src apps/viewer/src
echo "RESULT the next four must be red:"
job red-mutations pkg mutations src/set-and-member-names.test.ts src/stored-set-rows.test.ts &
job red-create pkg create src/in-store/copy-keeps-property-edit.test.ts &
job red-rules pkg rules src/engine/rule-engine.test.ts src/ids/rule-set-to-ids.test.ts &
wait
job red-viewer viewer 'same-joined-names'
git checkout -q HEAD -- . ; echo "RESULT finished on $(git rev-parse HEAD)"
