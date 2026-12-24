#!/usr/bin/env bash
# Undo and redo on main, before the ordered rows, and with them, in rotating order on one machine. Usage: bash bench/run.sh [rounds]
set -eu -o pipefail
cd "$(git rev-parse --show-toplevel)"
MAIN=0f48367f2333bb0c291ef5da864375619fb00847
BEFORE=60223fb3e2b2ccce3d4fe83abc0ed73f339f1831
NEW=$(git rev-parse HEAD); T=$(mktemp -d); M=packages/mutations; D=$M/dist
H=apps/viewer/src/store/slices/mutation-history-apply.ts; J=apps/viewer/src/components/viewer/export-changes-json.ts
back() { git restore --source=HEAD --staged --worktree $M/src $H $J; [ ! -d "$T/dist.new" ] || { rm -rf $D; cp -R "$T/dist.new" $D; }; }
build() { rm -rf $D $M/*.tsbuildinfo; (cd $M && pnpm exec tsc); mkdir "$T/$1"; cp -R $D "$T/dist.$1"; cp $H $J "$T/$1"; }
at() { git restore --source=$1 --staged --worktree $M/src $H $J; }
git diff --quiet HEAD -- $M/src $H $J || { echo "the sources have changes, stopping"; exit 1; }
for c in $MAIN $BEFORE; do git cat-file -e "$c^{commit}" || { echo "commit $c is missing, fetch it"; exit 1; }; done
trap back EXIT
build new; at $BEFORE; build before; at $MAIN; build main
for v in main before; do if diff -rq "$T/dist.$v" "$T/dist.new" > /dev/null; then echo "$v and new are the same, stopping"; exit 1; fi; done
# The viewer's tsconfig paths send @ifc-lite/mutations to src, so every version needs its own sources as well as its own build.
commit() { case $1 in main) echo $MAIN;; before) echo $BEFORE;; new) echo $NEW;; esac; }
run() { rm -rf $D; cp -R "$T/dist.$1" $D; at "$(commit "$1")"
  (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs src/store/slices/undo-bench.tmp.ts "$1" 2>&1 | grep -E "BENCH|ONEELEMENT|Error" | tee -a "$T/log"); }
uptime
echo "== edits of one element, undone and redone one by one"
for r in 1 2 3; do for n in 1250 2500 5000 10000; do
  if [ $((r%2)) = 1 ]; then BENCH_ONE=$n run main; BENCH_ONE=$n run new; else BENCH_ONE=$n run new; BENCH_ONE=$n run main; fi
  [ $r != 1 ] || BENCH_ONE=$n run before
done; done
echo "== batch undo and redo, rename, one write"
for i in $(seq 1 "${1:-6}"); do date +%H:%M:%S; case $((i%3)) in 0) o="main before new";; 1) o="before new main";; 2) o="new main before";; esac; for v in $o; do run $v; done; done
uptime; echo "== summary"; python3 bench/sum.py "$T/log"
