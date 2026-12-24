#!/bin/bash
# Open edges and volume of the elements in the open-edge issues, for three commits. Result: ~/out/part-*.txt, end marker ~/done
HERE=$(cd "$(dirname "$0")" && pwd); O=$HOME/out; mkdir -p $O/raw; REPO=$(pwd)
trap 'touch ~/done' EXIT
export CARGO_TARGET_DIR=$HOME/target CARGO_TERM_COLOR=never CARGO_PROFILE_SERVER_RELEASE_LTO=off CARGO_PROFILE_SERVER_RELEASE_CODEGEN_UNITS=16
for t in main:4ac5bb01bda6775d398ff47dfcc04359cc479e68 brep:b2c8f9c9dd0e2c643fb34c9cd370f2284f1c2acd corner:71c0f2167669bbf8ab7a8f7abdac7dbbe644612a near:ec1a0148fdbeb94e8fff8d623f883f9f61a9929b; do
  n=${t%%:*}; c=${t##*:}
  git fetch -q origin $c && git worktree add -q --detach ~/t-$n $c && git -C ~/t-$n apply $HERE/census.patch || { echo "SETUP $n failed" >> $O/log; continue; }
  if [ $n = main ]; then (cd ~/t-main && node scripts/fixtures/fetch-fixtures.mjs > $O/fixtures.log 2>&1; echo "fixtures exit=$?" >> $O/log); fi
  (cd ~/t-$n && touch rust/geometry/src/lib.rs rust/processing/src/lib.rs && cargo build --profile server-release -p ifc-lite-processing --example mesh_census > $O/build-$n.log 2>&1); echo "build $n exit=$? $(git -C ~/t-$n rev-parse HEAD)" >> $O/log
  mv ~/target/server-release/examples/mesh_census ~/census-$n
done
M=~/t-main/tests/models; F=~/t-main/rust/geometry/tests/fixtures
one() { n=$1 mode=$2 k=$3 ids=$4 f=$5; [ -x ~/census-$n ] || return
  [ $mode = own ] && export R2_OWN=1 || export R2_TRACE=1
  if [ "$ids" = all ]; then unset R2_TRACE; set --; else set -- --ids $ids; fi
  timeout 900 ~/census-$n "$@" "$f" > $O/raw/$n-$mode-$k.jsonl 2> $O/raw/$n-$mode-$k.err; echo "$n $mode $k exit=$?" >> $O/runs; }
export -f one; export O
jobs() { for n in main brep corner near; do for mode in world own; do
  printf '%s\0' $n $mode i098 1016983,1017574,1711803,557264,459321,756752,926945,13737,291556 "$M/ara3d/ISSUE_098_R8_F1_MAB_AR_M3_XX_XXX_MO_7000.IFC"
  printf '%s\0' $n $mode i021 23211,10392 "$M/ara3d/ISSUE_021_Mini Project.ifc"
  printf '%s\0' $n $mode rvt01 7403,7295,11627,12449,37455 "$M/various/rvt01.ifc"
  printf '%s\0' $n $mode soff 92642 "$M/ara3d/S_Office_Integrated Design Archi.ifc"
  printf '%s\0' $n $mode i129 57084 "$M/ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc"
  printf '%s\0' $n $mode dental 1757,1673 "$M/ara3d/dental_clinic.ifc"
  printf '%s\0' $n $mode v5c 1512699 $F/issue_098_wall_V5C.ifc
  printf '%s\0' $n $mode wallw 928204 $F/issue_098_wall_W.ifc
  [ $n = brep ] || for w in "i021:$M/ara3d/ISSUE_021_Mini Project.ifc" "rvt01:$M/various/rvt01.ifc" "dental:$M/ara3d/dental_clinic.ifc" "i129:$M/ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc" "soff:$M/ara3d/S_Office_Integrated Design Archi.ifc"; do
    printf '%s\0' $n $mode all-${w%%:*} all "${w#*:}"; done
done; done; }
jobs | xargs -0 -n5 -P3 bash -c 'one "$@"' _
python3 $HERE/table.py $O
