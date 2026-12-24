#!/bin/bash
# steps.sh base=SHA name=SHA...: every public model through each version, own origins, then world. Results: ~/parts/part-01.txt and on, at most 1,500 characters each.
H=$(cd "$(dirname "$0")" && pwd); r=0; O=$HOME/parts; rm -rf "$O"; mkdir -p "$O"; n=(); for v; do n+=("${v%%=*}"); done
for f in 1 0; do [ $f = 1 ] && k= || k=1; SPLIT=1 KEEP=$k bash "$H/run.sh" 0 1 $f "$@" || r=1; cp "$HOME/meshes-out/all.txt" "$HOME/all-$f.txt"
  python3 -I "$H/prs.py" "$HOME/meshes/tab" $f "${n[@]}" > "$HOME/prs-$f.txt" 2>&1 || r=1; done
{ for f in 1 0; do cat "$HOME/prs-$f.txt"; grep -aE '^RESULT (part|table|FAILED|STOP)|PANIC|DIFFER|FAILED CUTS' "$HOME/all-$f.txt"; done
  for f in 1 0; do echo "== LIST frame $f"; cat "$HOME/list-$f.txt"; done; } |
  awk -v o="$O" 'BEGIN{i=1} {if(n+length($0)+1>1500){i++;n=0} n+=length($0)+1; f=sprintf("%s/part-%02d.txt",o,i); print > f}'
ls "$O" | wc -l; exit $r
