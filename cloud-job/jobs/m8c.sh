#!/bin/bash
SRC="packages/export/src packages/create/src packages/cli/src packages/sdk/src apps/viewer/src rust/export/src"
L=$(mktemp -d); has() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$1"; }
pick() { sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$1" | grep -aE '^ *(Tests|Test Files) +[0-9]|^. (tests|pass|fail|skipped) [0-9]|^test result' | tr -s ' ' | tr '\n' ' ' | cut -c1-300; }
green() { local n=$1 d=$2; shift 2; (cd "$d" && "$@") > "$L/$n" 2>&1; local c=$?; echo "RESULT $n exit=$c $(pick "$L/$n")"; [ $c = 0 ] || sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/$n" | grep -aE -A8 '^ *(FAIL|×|✖) |AssertionError|error TS|^error' | head -60; }
fell() { sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/r-$1" | grep -aE '^ *(×|FAIL) |^test .*FAILED$|^error' | sort -u | cut -c1-150 | sed "s/^ */RESULT   fell: $1: /" | head -${2:-2}; }
red() { local n=$1 d=$2; shift 2; if git diff --quiet HEAD -- $SRC; then echo "RESULT without-$n: NOTHING WAS CHANGED"; return; fi
  (cd "$d" && "$@") > "$L/r-$n" 2>&1; local c=$?; echo "RESULT without-$n exit=$c (must not be 0) $(pick "$L/r-$n")"; fell "$n"; git checkout -q HEAD -- $SRC; }
B=ed3f16196e0d44f908cd98aa68a599287645ad3e; has $B; C=packages/create; S=$C/src
green types-create $C pnpm run typecheck; green tests-create $C pnpm run test
V="pnpm exec vitest run"
git checkout -q $B -- $S/ifc-creator-definitions.ts; red 14815 $C $V src/ifc-creator-set-refusals.test.ts
git checkout -q $B -- $S/cost-authoring-rules.ts $S/ifc-creator-cost.ts $S/in-store/cost.ts; red 14818 $C $V src/ifc-creator-cost.test.ts src/in-store/cost.test.ts
git checkout -q $B -- $S/in-store/deleted-definitions.ts $S/in-store/edit/metadata-clone-effective.ts $S/in-store/edit/metadata-clone.ts; red 14881 $C $V src/in-store/edit/metadata-clone-reads.test.ts
git checkout -q $B -- $S/in-store/storey/wall-height-quantities.ts; red 14883 $C $V src/in-store/storey/wall-height-quantities.test.ts
echo "RESULT left over: $(git status --short -- $SRC | wc -l) changed files"
