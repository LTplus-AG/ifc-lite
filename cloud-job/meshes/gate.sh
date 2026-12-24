#!/bin/bash
# gate.sh STEP... with STEP = named:<sha> | full:<sha>:<geometry features or none>[:processing]
# named: the two tests a reviewer asked for, for no gate, each gate and both. full: a whole suite. Checks out each commit in turn.
set -uo pipefail; bad=0; O=$HOME/meshes-out; mkdir -p "$O"; T0=$SECONDS
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 IFC_LITE_REQUIRE_FIXTURES=1
for p in DEV TEST; do export CARGO_PROFILE_${p}_OPT_LEVEL=1 CARGO_PROFILE_${p}_DEBUG=0; done
say(){ echo "RESULT $*" | cut -c1-230 | tee -a "$O/out-1.txt"; }
go(){ git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$1"; git checkout -q -f --detach "$1" && [ "$(git rev-parse HEAD)" = "$1" ] || { say "STOP no commit $1"; exit 2; }; }
sums(){ awk '/^test result:/{p+=$4;f+=$6;i+=$8} END{print "passed=" p+0 " failed=" f+0 " ignored=" i+0}' "$1"; }
one(){ # sha features package test-file test-name
  [ -f "rust/${3#ifc-lite-}/tests/$4.rs" ] && grep -q "fn $5\b" "rust/${3#ifc-lite-}/tests/$4.rs" || return 0
  local a=(); [ "$2" = none ] || a=(--features "ifc-lite-geometry/${2//,/,ifc-lite-geometry/}")
  cargo test --locked -p "$3" "${a[@]}" --test "$4" -- --exact "$5" > "$HOME/n.log" 2>&1; local rc=$?
  say "${1:0:10} [$2] $5: $(grep -aoE "^test $5 \.\.\. .*" "$HOME/n.log" | sed 's/.*\.\.\. //' | head -1) exit=$rc"
  [ $rc = 0 ] || { bad=1; grep -aE '^error|panicked|assert|left:|right:' -A2 "$HOME/n.log" | head -12 | cut -c1-200 | sed 's/^/RESULT   /' | tee -a "$O/out-1.txt"; }; }
for s; do IFS=: read -r kind sha feat extra <<< "$s"; go "$sha"; t=$SECONDS
  if [ "$kind" = named ]; then for f in none csg_manifold_gate csg_topology_gate csg_manifold_gate,csg_topology_gate; do
      one "$sha" $f ifc-lite-processing issue_14444_mitred_wall issue_14444_a_mitred_wall_stays_closed_after_its_opening_is_cut
      one "$sha" $f ifc-lite-geometry issue_960_segmented_roof_clip segmented_roof_walls_openings_are_cut_with_their_reveals_14533; done
  else a=(-p ifc-lite-geometry); [ -z "$extra" ] || a+=(-p "ifc-lite-$extra"); [ "$feat" = none ] || a+=(--features "ifc-lite-geometry/${feat//,/,ifc-lite-geometry/}")
    cargo test --locked --no-fail-fast "${a[@]}" > "$HOME/g.log" 2>&1; rc=$?; cat "$HOME/g.log"; say "full ${sha:0:10} [$feat] ${extra:+with $extra }exit=$rc $(sums "$HOME/g.log") $((SECONDS-t)) s"
    [ $rc = 0 ] || { bad=1; { grep -aE '^test .*FAILED$' "$HOME/g.log" | sort -u; grep -aE '^error|panicked at' -A2 "$HOME/g.log" | head -30; } | cut -c1-200 | sed 's/^/RESULT   /' | tee -a "$O/out-2.txt"; }; fi
done; say "done $((SECONDS-T0)) s"; exit $bad
