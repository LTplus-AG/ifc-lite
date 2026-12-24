# r1-probe.sh <commit>: volume error and open edges of the turned recesses, per cut and route
set -u
P=$HOME/r1-probe; rm -rf "$P"; git fetch -q origin "$1"; git worktree add -q --detach "$P" "$1" && cd "$P" || exit 1
export CARGO_TARGET_DIR=$P/target; O=$HOME/job/probe; mkdir -p "$O"
cargo test -p ifc-lite-geometry --test split_wall_recess_tilted --test issue_14855_slightly_turned_recess --no-run > "$O/build.log" 2>&1 || { grep -A12 '^error' "$O/build.log" | sed 's/^/[#build] /' | head -40; exit 1; }
one() { # mode route
  local f="$O/$1-$2.txt"; local -a v=(); [ "$1" = bounds ] || v+=("R1X=$1"); [ "$2" = default ] || v+=(IFC_LITE_PRISM_CUT=0 IFC_LITE_VOID_2D=0 IFC_LITE_RECT_FAST=0)
  env "${v[@]}" cargo test -q -p ifc-lite-geometry --test split_wall_recess_tilted r1_probe -- --ignored --nocapture > "$f" 2>&1
  grep -a '^R1 ' "$f" | awk -v n="$1/$2" '{e=$3<0?-$3:$3; t++; s+=e; if(e>m)m=e; w=e>0.05; if(w)a++; if($4)x++; if($5)y++; if(w||$4||$5){if(c++<60)b=b" "$2":"$3":"$4":"$5}} END{printf "[#%s] %d cases, volume wrong %d, open exact %d, open 1mm %d, worst %.3f l, sum %.3f l\n",n,t,a,x,y,m,s; k=split(b,q," "); l=""; for(i=1;i<=k;i++){l=l" "q[i]; if(length(l)>150){print "[#] "l; l=""}} if(l!="")print "[#] "l}'
  env "${v[@]}" cargo test -q -p ifc-lite-geometry --test issue_14855_slightly_turned_recess -- --nocapture 2>&1 | grep -aE '^test result|^[0-9]+ cuts' | sed "s|^|[#14855 $1/$2] |"
}
for m in bounds real exact free; do for r in default exact; do one $m $r > "$O/sum-$m-$r" & done; done; wait
cat "$O"/sum-* | tee "$O/all.txt"
(cd "$O" && split -C 1700 -d all.txt part-)
