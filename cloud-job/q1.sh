#!/bin/bash
# Assertion text of the one failing test on the #15554 R2 candidate.
W=$HOME/err; mkdir -p $W; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
git worktree add -q --detach $W/repo HEAD && cd $W/repo
s=8859c86a9bf83921beabbb80be507560fbb60938; git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s"; git checkout -q -f --detach $s
cargo test -p ifc-lite-geometry --lib router::voids::closed_cut::tests::split_cavity_obeys_the_quality_floor_14853 -- --exact >$W/c.log 2>&1; rc=$?
echo "HEAD $(git rev-parse --short=12 HEAD) rc=$rc"
grep -a -A12 'panicked at' $W/c.log | grep -v '^note' | cut -c1-200 | head -c 1200
