#!/bin/bash
# Runs several cloud-run.sh jobs one after the other on one machine: several.sh "<args>" "<args>" ...
# Each result is kept in ~/results/<n>/; end marker: ~/results/done
HERE=$(cd "$(dirname "$0")" && pwd); O=$HOME/results; rm -rf "$O"; mkdir -p "$O"; n=0
for a in "$@"; do n=$((n+1)); mkdir -p "$O/$n"; echo "$(date +%T) job $n: $a" >> "$O/progress"
  eval "bash \"$HERE/cloud-run.sh\" $a" > "$O/$n/run.log" 2>&1
  cp "$HOME"/job/{summary,report,detail-1,detail-2,detail-3}.txt "$O/$n/" 2>/dev/null || echo "NO RESULT: $(tail -5 "$O/$n/run.log")" > "$O/$n/summary.txt"
  git worktree remove --force "$HOME/job/repo" 2>/dev/null; git worktree prune
done
touch "$O/done"
