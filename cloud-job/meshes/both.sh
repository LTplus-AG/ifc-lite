#!/bin/bash
# both.sh base=SHA name=SHA...: run.sh for the world frame and then for own origins. out-1..4 hold the first, out-5..8 the second.
H=$(cd "$(dirname "$0")" && pwd); O=$HOME/meshes-out; r=0
bash "$H/run.sh" 0 1 0 "$@" || r=1; rm -rf "$HOME/m0"; mv "$O" "$HOME/m0"
bash "$H/run.sh" 0 1 1 "$@" || r=1; for i in 4 3 2 1; do [ ! -e "$O/out-$i.txt" ] || mv "$O/out-$i.txt" "$O/out-$((i+4)).txt"; [ ! -e "$HOME/m0/out-$i.txt" ] || cp "$HOME/m0/out-$i.txt" "$O/"; done; exit $r
