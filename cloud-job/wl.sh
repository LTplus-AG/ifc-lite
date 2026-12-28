#!/bin/bash
# wasm32 clippy of the geometry library alone on two candidates.
W=$HOME/err; mkdir -p $W; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
git worktree add -q --detach $W/repo HEAD && cd $W/repo
rustup target add wasm32-unknown-unknown >$W/t.log 2>&1
for s in 60f86115b206272234e33acedda8f9a463cbf51f 8859c86a9bf83921beabbb80be507560fbb60938; do
  git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s"; git checkout -q -f --detach "$s"
  cargo clippy --locked --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings >$W/c.log 2>&1; rc=$?
  echo "${s:0:12} head=$(git rev-parse --short=12 HEAD) wasm32-geometry-lib rc=$rc"; [ $rc = 0 ] || grep -a -A3 '^error' $W/c.log | head -8 | cut -c1-150
done
