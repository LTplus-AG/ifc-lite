#!/bin/bash
# run.sh: meshes.sh with its result also in parts of whole lines, ~/meshes-out/out-1.txt to out-8.txt.
H=$(cd "$(dirname "$0")" && pwd); O=$HOME/meshes-out; rm -rf "$O"; mkdir -p "$O"
bash "$H/meshes.sh" "$@" 2>&1 | tee "$O/all.txt"; rc=${PIPESTATUS[0]}
awk -v o="$O" 'BEGIN{i=1} {if(n+length($0)+1>1700 && i<8){i++;n=0} n+=length($0)+1; print > (o "/out-" i ".txt")}' "$O/all.txt"; exit "$rc"
