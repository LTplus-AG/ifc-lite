#!/usr/bin/env bash
# Undo and redo, old against new, in alternating order on one machine. Usage: bash bench/run.sh [pairs]
set -eu -o pipefail
cd "$(git rev-parse --show-toplevel)"
OLD=6b4a6fcf9114315e722ddf6d5759363588a73573
T=$(mktemp -d); M=packages/mutations; D=$M/dist
H=apps/viewer/src/store/slices/mutation-history-apply.ts; J=apps/viewer/src/components/viewer/export-changes-json.ts
back() { git restore --source=HEAD --staged --worktree $M/src $H $J; rm -rf $D; cp -R "$T/dist.new" $D; }
build() { rm -rf $D $M/*.tsbuildinfo; (cd $M && pnpm exec tsc); mkdir "$T/$1"; cp -R $D "$T/dist.$1"; cp $H $J "$T/$1"; }
git diff --quiet HEAD -- $M/src $H $J || { echo "the sources have changes, stopping"; exit 1; }
git cat-file -e "$OLD^{commit}" || { echo "commit $OLD is missing, fetch more history"; exit 1; }
build new; trap back EXIT
git restore --source=$OLD --staged --worktree $M/src $H $J; build old
if diff -rq "$T/dist.old" "$T/dist.new" > /dev/null; then echo "old and new are the same, stopping"; exit 1; fi
run() { rm -rf $D; cp -R "$T/dist.$1" $D; cp "$T/$1/mutation-history-apply.ts" $H; cp "$T/$1/export-changes-json.ts" $J
  (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs src/store/slices/undo-bench.tmp.ts "$1" 2>&1 | grep -E "BENCH|ONEELEMENT|Error" | tee -a "$T/log"); }
uptime
for i in $(seq 1 "${1:-10}"); do date +%H:%M:%S; if [ $((i%2)) = 1 ]; then run old; run new; else run new; run old; fi; done
echo "== edits of one element, undone one by one: one pair for each size"
for n in 2500 5000 10000; do for v in old new; do BENCH_ONE=$n run $v; done; done
uptime; echo "== summary"; python3 bench/sum.py "$T/log"
