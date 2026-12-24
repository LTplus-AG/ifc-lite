#!/bin/bash
# Each new test with its fix and without it. Result: ~/out/tests.txt
HERE=$(cd "$(dirname "$0")" && pwd); O=$HOME/out; mkdir -p $O; T=$O/tests.txt; : > $T
export CARGO_TARGET_DIR=$HOME/target-tests CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_DEBUG=0
t() { local n=$1; shift; "$@" > $O/t.log 2>&1; echo "== $n: exit=$?" >> $T
  grep -aE '^error|^test result|^own origin|^test .*FAILED|^(boundary|first corner|assertion|  left|  right)' $O/t.log | cut -c1-200 | awk '!s[$0]++' | head -14 >> $T; }
P=4d4ec30d5ada9c6404194d6526c61491e07562e7; Q=529d09f22352f9dbf0bebac3f9d802e43fbd1e0b
N=ec1a0148fdbeb94e8fff8d623f883f9f61a9929b
for c in $P $Q $N; do git fetch -q origin $c && git worktree add -q --detach ~/c-${c:0:8} $c || echo "SETUP $c failed" >> $T; done
cd ~/c-${P:0:8}; echo "HEAD $(git rev-parse HEAD)" >> $T
t '14768 with the fix' cargo test -p ifc-lite-geometry --lib -- issue_14768
t '14762 beam without the 14824 fix' cargo test -p ifc-lite-geometry --test issue_14762_beam_last_cut -- --nocapture
sed -i 's/let flipped = plane.reversed();/let flipped = Plane::new(plane.point, -plane.normal);/' rust/geometry/src/router/layers/slice.rs
echo "changed: $(git diff --stat | tail -1)" >> $T
t '14768 with the old flip (must fail)' cargo test -p ifc-lite-geometry --lib -- issue_14768
cd ~/c-${Q:0:8}; echo "HEAD $(git rev-parse HEAD)" >> $T
t '14824 with the fix, all csg and layer tests' cargo test -p ifc-lite-geometry --lib -- csg:: router::layers
t '14762 beam with the 14824 fix' cargo test -p ifc-lite-geometry --test issue_14762_beam_last_cut -- --nocapture
sed -i 's/corners.find(p).unwrap_or_else/None.unwrap_or_else/' rust/geometry/src/csg/consolidate/conform/corners.rs
echo "changed: $(git diff --stat | tail -1)" >> $T
t '14824 without the fix (must fail)' cargo test -p ifc-lite-geometry --lib -- issue_14824
cd ~/c-${N:0:8}; echo "HEAD $(git rev-parse HEAD)" >> $T
cp -r ~/c-${Q:0:8}/rust/geometry/tests/issue_14762_beam_last_cut.rs rust/geometry/tests/; cp ~/c-${Q:0:8}/rust/geometry/tests/fixtures/issue_14762_beam.ifc rust/geometry/tests/fixtures/
t '14824 with the plane limit, all csg and layer tests' cargo test -p ifc-lite-geometry --lib -- csg:: router::layers
t '14762 beam with the plane limit' cargo test -p ifc-lite-geometry --test issue_14762_beam_last_cut -- --nocapture
node scripts/fixtures/fetch-fixtures.mjs > $O/fixtures0.log 2>&1
t 'tilted recess, limit' cargo test -p ifc-lite-geometry --test split_wall_recess_tilted
t 'roof 1112, limit' cargo test -p ifc-lite-geometry --test issue_1007_real_opening_no_bridge
t 'ISSUE_129, limit' cargo test -p ifc-lite-geometry --test triangulation_invariance -- issue_129_mixed
