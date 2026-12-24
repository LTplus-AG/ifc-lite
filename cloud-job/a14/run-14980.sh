#!/usr/bin/env bash
# #14980: runs scripts/exp-14980.sh at its own commit and keeps the output short.
set -u
SHA=57d3eeb29a619d19229c84e8634be1cf6c1d44fa
W=${W:-$HOME/cmp}; T=$W/tree-14980
git worktree add -q --detach "$T" "$SHA" 1>&2 || exit 2
cd "$T" && JOBS=4 LIMIT=4800 timeout 5200 bash scripts/exp-14980.sh "$SHA" >"$W/full.txt" 2>"$W/full.err"
echo "script exit $?"
grep -E '^(fixtures|build|cases|suite .* done|total)|^HEAD is' "$W/full.txt" | cut -c1-120
grep -m6 -A6 -E '^error' "$W/full.txt" | cut -c1-180
S=target/exp-14980/summary.txt
if [ -s "$S" ]; then
  # The table first and the trace after it, each with room of its own.
  sed '/^TRACE at/,$d' "$S" | head -c 3200; echo
  sed -n '/^TRACE at/,$p' "$S" | cut -c1-230 | head -c 1250
else
  tail -c 900 "$W/full.err"; tail -c 900 "$W/full.txt"
fi
