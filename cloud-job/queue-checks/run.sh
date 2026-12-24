#!/bin/bash
# The two geometry checks that only the merge queue runs (test.yml: geometry-census, csg-accept-gates).
# run.sh census|gates <full SHA> <full main SHA>. Tests a trial merge of SHA with main; changes nothing outside $W.
set -u
MODE=$1; SHA=$2; MAIN=$3
H=$(cd "$(dirname "$0")" && pwd); W=$HOME/queuechecks; rm -rf "$W"; mkdir -p "$W"; O=$W/short.txt
say() { echo "$*" >> "$O"; }
finish() { say "END"; cat "$O"; touch "$W/done"; }
trap finish EXIT
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" || { say "STOP worktree"; exit 1; }
if ! git merge-base --is-ancestor "$MAIN" HEAD; then
  git -c user.name=trial -c user.email=trial@localhost merge -q --no-edit "$MAIN" > "$W/merge.txt" 2>&1 || { say "STOP merge conflict"; tail -5 "$W/merge.txt" >> "$O"; exit 1; }
fi
say "JOB $MODE sha=$SHA main=$MAIN tree=$(git rev-parse HEAD^{tree})"
node scripts/fixtures/fetch-fixtures.mjs > "$W/fixtures.txt" 2>&1
node scripts/fixtures/fetch-fixtures.mjs --check >> "$W/fixtures.txt" 2>&1 || { say "STOP fixtures"; tail -3 "$W/fixtures.txt" >> "$O"; exit 1; }
export IFC_LITE_REQUIRE_FIXTURES=1 INSTA_UPDATE=no CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
fail=0
t() { # name, command...
  local n=$1 c; shift; "$@" > "$W/$n.txt" 2>&1; c=$?; [ $c -eq 0 ] || fail=1
  say "$n exit=$c targets_ok=$(grep -c '^test result: ok' "$W/$n.txt") passed=$(awk '/^test result/{for(i=1;i<=NF;i++)if($i=="passed;")s+=$(i-1)}END{print s+0}' "$W/$n.txt") failed=$(grep -E '^test .* FAILED$' "$W/$n.txt" | awk '{print $2}' | sort -u | head -20 | tr '\n' ' ')"
  [ $c -eq 0 ] || grep -m3 -A6 -E '^error|panicked at' "$W/$n.txt" | cut -c1-300 >> "$O"
}
G=rust/geometry/tests/manifests/watertightness_census.tsv; R=target/watertightness_census.run.tsv
if [ "$MODE" = census ]; then
  t runnable node scripts/ci-assert-runnable-cargo-tests.mjs --package ifc-lite-geometry --features triangulation-alt --test triangulation_invariance
  rm -f "$R"; t census cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance -- --nocapture
  if [ -s "$R" ]; then cp "$R" "$W/rows.tsv"; python3 -I "$H/rows.py" "$G" "$W/rows.tsv" >> "$O"; else say "STOP no rows file"; fail=1; fi
  t prism_off env IFC_LITE_PRISM_CUT=0 cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance -- --exact --nocapture issue_129_mixed_bool2d_residual_preserves_established_topology
  grep -q 'test result: ok. 1 passed' "$W/prism_off.txt" || { say "prism_off did not run its one test"; fail=1; }
elif [ "$MODE" = gates ]; then
  for f in csg_manifold_gate csg_topology_gate csg_manifold_gate,csg_topology_gate; do
    n=${f//csg_/}; n=${n//,/_and_}
    t "clippy_$n" cargo clippy -p ifc-lite-geometry --features "$f" --all-targets -- -D warnings
    t "test_$n" cargo test -p ifc-lite-geometry --features "$f" --no-fail-fast
  done
else say "STOP unknown mode"; fail=1; fi
if [ $fail -eq 0 ]; then say "RESULT GREEN"; else say "RESULT RED"; fi
exit $fail
