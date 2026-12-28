#!/bin/bash
# Captures what c4-14983r2 moves: the insta snapshot and the alt-triangulation census.
set -u
SHA=f2b75926c95cda48fa3ea34bebf3c6cda0f34fc0
W=$HOME/job; rm -rf "$W"; mkdir -p "$W"
git cat-file -e "$SHA^{commit}" 2>/dev/null || git fetch -q origin "$SHA"
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" || exit 1
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_TEST_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
node scripts/fixtures/fetch-fixtures.mjs > "$W/fixtures.log" 2>&1; F=$?
INSTA_UPDATE=always INSTA_FORCE_PASS=1 cargo test --locked -p ifc-lite-geometry --test geometry_correctness_harness > "$W/snap.log" 2>&1; A=$?
git diff -U2 -- rust > "$W/snap.diff"; ST=$(git diff --stat -- rust | tail -4); NEW=$(git status --short | grep -c '\.snap\.new'); git checkout -q -- rust
rm -f target/watertightness_census.run.tsv
cargo test --locked -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance watertightness_census_and_triangulator_invariance -- --exact --nocapture > "$W/census.log" 2>&1; B=$?
diff rust/geometry/tests/manifests/watertightness_census.tsv target/watertightness_census.run.tsv > "$W/census.diff"; D=$?
{ echo "HEAD $(git rev-parse HEAD) fixtures=$F snapshot_run=$A census_run=$B census_diff_rc=$D snap_new=$NEW"
  grep -h '^test result' "$W/snap.log" "$W/census.log"
  echo "== snapshot stat"; echo "$ST"
  echo "== snapshot diff $(wc -c < "$W/snap.diff") bytes"; head -c 6000 "$W/snap.diff"
  echo "== census diff $(wc -c < "$W/census.diff") bytes $(grep -c '^<' "$W/census.diff") golden rows $(grep -c '^>' "$W/census.diff") run rows"; head -n 1 rust/geometry/tests/manifests/watertightness_census.tsv | head -c 300; head -c 4500 "$W/census.diff"
  echo "== census log"; grep -aiE -A4 'worse|better|reclass|regress|new host|gone|open edge|panicked' "$W/census.log" | head -c 3000
} > "$W/out.txt"
