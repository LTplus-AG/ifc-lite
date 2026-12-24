#!/bin/bash
# queue.sh SHA GATE...: the two jobs of test.yml that only the merge queue runs, geometry-census and csg-accept-gates, with their own commands. GATE = manifold | topology | both
set -uo pipefail; s=$1; shift; bad=0; O=$HOME/meshes-out; mkdir -p "$O"; T0=$SECONDS; export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0
say(){ echo "RESULT $*" | cut -c1-230 | tee -a "$O/out-1.txt"; }
sums(){ awk '/^test result:/{p+=$4;f+=$6;i+=$8} END{print "passed=" p+0 " failed=" f+0 " ignored=" i+0}' "$1"; }
red(){ bad=1; { grep -aE '^test .*FAILED$' "$1" | sort -u; grep -aE '^error|panicked at' -A4 "$1"; } | cut -c1-220 | head -45 | sed 's/^/RESULT   /' | tee -a "$O/out-2.txt"; }
go(){ local n=$1 l=$HOME/q.log t=$SECONDS; shift; "$@" > "$l" 2>&1; local rc=$?; cat "$l"; say "$n exit=$rc $(sums "$l") $((SECONDS-t)) s"; [ $rc = 0 ] || red "$l"; }
git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$s"; git checkout -q -f --detach "$s" && [ "$(git rev-parse HEAD)" = "$s" ] || { say "STOP no commit $s"; exit 2; }
say "commit $s rust tree $(git rev-parse HEAD:rust)"
C=(-p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance); I=issue_129_mixed_bool2d_residual_preserves_established_topology
go runnable node scripts/ci-assert-runnable-cargo-tests.mjs --package ifc-lite-geometry --features triangulation-alt --test triangulation_invariance
go census cargo test "${C[@]}" -- --nocapture
f=target/watertightness_census.run.tsv; g=rust/geometry/tests/manifests/watertightness_census.tsv; [ -f $f ] || f=${CARGO_TARGET_DIR:-target}/watertightness_census.run.tsv
if [ -f "$f" ]; then say "census rows: $(wc -l < "$f") now, $(grep -vc '^#' $g) reviewed, $(diff <(grep -v '^#' $g | sort) <(grep -v '^#' "$f" | sort) | grep -c '^[<>]') differing lines"
  diff <(grep -v '^#' $g | sort) <(grep -v '^#' "$f" | sort) | grep '^[<>]' | cut -c1-200 | head -40 | sed 's/^/RESULT   /' | tee -a "$O/out-2.txt"; else say "NO census rows file"; bad=1; fi
IFC_LITE_PRISM_CUT=0 go prism-off cargo test "${C[@]}" -- --exact --nocapture $I; grep -aq 'test result: ok. 1 passed' "$HOME/q.log" || { say "prism-off: the one test did not pass"; bad=1; }
export CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only IFC_LITE_REQUIRE_FIXTURES=1
for x; do case $x in manifold) F=csg_manifold_gate;; topology) F=csg_topology_gate;; both) F=csg_manifold_gate,csg_topology_gate;; *) say "unknown gate $x"; bad=1; continue;; esac
  go "$x clippy" cargo clippy -p ifc-lite-geometry --features $F --all-targets -- -D warnings; go "$x tests" cargo test -p ifc-lite-geometry --features $F --no-fail-fast
  say "$x roof walls: $(grep -a 'segmented_roof_walls_openings_are_cut_with_their_reveals_14533' "$HOME/q.log" | grep -a '^test ' | head -1 | sed 's/.*\.\.\. //')"; done
say "done $((SECONDS-T0)) s"; exit $bad
