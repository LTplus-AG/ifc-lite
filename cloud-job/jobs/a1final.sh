#!/bin/bash
# Lane A1, final round: the whole suites of seven packages, two at a time, and the size of the parser worker in the
# viewer build. "RC <name> <code>": 0 is expected for each.
set -u
L=$HOME/a1; mkdir -p "$L"
suite() { local p=$1; ( cd "packages/$p" && NODE_OPTIONS="${NODE_OPTIONS:-}" pnpm run test ) > "$L/$p" 2>&1; local rc=$?
  sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$L/$p" > "$L/$p.txt"
  { echo "RC $p $rc $(grep -E '^. (tests|pass|fail|cancelled|skipped) [0-9]+$|^ *(Test Files|Tests) +[0-9]' "$L/$p.txt" | tr -s ' ' | tr '\n' ' ')"
    [ $rc = 0 ] || grep -E '^ *not ok |^ *(FAIL|×|✖) |AssertionError' "$L/$p.txt" | cut -c1-170 | awk '!s[$0]++' | head -8; } > "$L/$p.res"; cat "$L/$p.res"; }
export -f suite; export L
printf '%s\0' export parser mcp ifcx cli sdk create | xargs -0 -P2 -I{} bash -c 'suite "$1"' _ {}
pnpm --filter @ifc-lite/viewer run build > "$L/build" 2>&1; echo "RC viewer-build $?"
for f in $(find apps/viewer/dist -name 'parser.worker*.js'); do echo "RC worker-size 0 $(basename "$f") $(stat -c %s "$f") bytes, main 1358110"; done
