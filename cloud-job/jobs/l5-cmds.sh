#!/bin/bash
# l5-cmds.sh <file> <n>: runs the commands in <file>, one per line and independent of each other, n at a time; results in order
F=$1; D=$(mktemp -d); all=0; export D
one() { bash -c "$2" < /dev/null > "$D/$1.log" 2>&1; echo $? > "$D/$1.rc"; }; export -f one
i=0; while IFS= read -r c; do [ -n "$c" ] || continue; i=$((i+1)); printf '%s\0%s\0' "$i" "$c"; done < "$F" | xargs -0 -n2 -P"${2:-2}" bash -c 'one "$1" "$2"' _
i=0; while IFS= read -r c; do [ -n "$c" ] || continue; i=$((i+1)); r=$(cat "$D/$i.rc" 2>/dev/null || echo "NOT RUN"); [ "$r" = 0 ] || all=1
  sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$D/$i.log" > "$D/$i.txt"; echo "RC $r ${c:0:90} $(grep -aE '^ *Tests +[0-9]' "$D/$i.txt" | tr -s ' ' | tail -1)"
  [ "$r" = 0 ] || { grep -aE 'error TS|^ *(FAIL|×)|AssertionError|^Error' "$D/$i.txt" | awk '!s[$0]++' | head -20; echo "- tail"; tail -5 "$D/$i.txt"; } | cut -c1-240 | sed 's/^/RC   /'; done < "$F"
exit $all
