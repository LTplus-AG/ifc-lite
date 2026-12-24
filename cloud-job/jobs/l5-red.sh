#!/bin/bash
# l5-red.sh: run on main. For each branch in red.list: its tests and the files it adds, on main's code. The tests of a fix must be red.
H=$(cd "$(dirname "$0")" && pwd)
one() { n=$1; sha=$2; X="$TMPDIR/x$n"; mkdir -p "$X"; export TMPDIR="$TMPDIR/t$n/"; mkdir -p "$TMPDIR"
  git archive "$sha" $(cat "$H/red-$n.files") | tar -x -C "$X" || { echo "RC FILES NOT FOUND $sha"; return; }
  T=$(grep -E '\.test\.(ts|tsx|mjs)$' "$H/red-$n.files")
  for d in $(echo "$T" | grep -E '^(apps|packages)/' | cut -d/ -f1,2 | sort -u); do c="$d-red-$n"; cp -a "$d" "$c"; cp -a "$X/$d/." "$c/"; f=$(echo "$T" | grep "^$d/" | sed "s|^$d/||")
    if [ "$d" = apps/viewer ]; then VD=$c PAR=2 BRIEF=1 bash "$H/l5-tests.sh" $f
    else (cd "$c" && npx vitest run $f) > "$TMPDIR/v" 2>&1; r=$?; sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$TMPDIR/v" > "$TMPDIR/v2"
      echo "RC $r $d $(grep -aE '^ *Tests ' "$TMPDIR/v2" | tr -s ' ')"; grep -aE '^ *(FAIL|×)|Error:' "$TMPDIR/v2" | awk '!s[$0]++' | head -6 | cut -c1-150 | sed 's/^/RC   red /'; fi; done
  for f in $(echo "$T" | grep '^scripts/'); do cp "$X/$f" "$f"; node --test --test-reporter=tap "$f" > "$TMPDIR/s" 2>&1; echo "RC $? $f $(grep -aE '^# (tests|pass|fail) ' "$TMPDIR/s" | tr -d '#\n')"; grep -aE '^ *not ok ' "$TMPDIR/s" | head -3 | cut -c1-150 | sed 's/^/RC   red /'; git checkout -q -- "$f"; done; }
while read -r n sha; do git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch -q origin "$sha"; done < "$H/red.list"
while read -r n sha; do (one "$n" "$sha") > "$TMPDIR/out-$n" 2>&1 < /dev/null & [ "$n" != 14777 ] || wait; done < "$H/red.list"; wait
while read -r n sha; do echo "RC == #$n ${sha:0:10}"; awk -f "$H/l5-sum.awk" "$TMPDIR/out-$n" | fold -w 190 | sed '2,$s/^/RC   /'; done < "$H/red.list"
while read -r n sha; do echo "RC ==== #$n $sha: its tests on main's code"; cat "$TMPDIR/out-$n"; done < "$H/red.list"
rm -rf apps/*-red-* packages/*-red-*; exit 0
