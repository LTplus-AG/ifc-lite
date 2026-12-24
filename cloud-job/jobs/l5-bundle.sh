#!/bin/bash
# l5-bundle.sh <name>: runs every line of jobs/<name>.bundle as one cloud-run.sh job, one after the other.
# Result of job i: ~/out/<i>_part_* (pieces of 1700 characters), then ~/out/<i>.done; at the end ~/out/done
H=$(cd "$(dirname "$0")" && pwd); O=$HOME/out; rm -rf "$O"; mkdir -p "$O"; i=0
while IFS= read -r line <&3; do [ -n "$line" ] || continue; i=$((i+1))
  rm -rf "$HOME/job"; git worktree prune
  eval "set -- $line"; e=""; case "$1" in MERGE=*) e=$1; shift;; esac
  env $e bash "$H/../cloud-run.sh" "$@" < /dev/null > "$O/$i.log" 2>&1
  W=$HOME/job
  { echo "JOB $i: $line"; [ -f "$W/summary.txt" ] && cat "$W/summary.txt" || { echo "NO SUMMARY"; tail -30 "$O/$i.log"; }
    echo; echo "-- results"; grep -a '^RESULT' "$W/report.txt" | cut -c1-420
    if grep -aq '^RC ' "$W/command.log"; then grep -a '^RC ' "$W/command.log" | cut -c1-260; else cat "$W/fail.txt"; fi; } 2>/dev/null | head -c 17000 > "$O/$i.txt"
  split -b 1700 "$O/$i.txt" "$O/${i}_part_"; touch "$O/$i.done"
done 3< "$H/$1.bundle"
touch "$O/done"
