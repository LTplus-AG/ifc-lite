export CARGO_TERM_COLOR=never CARGO_TARGET_DIR=$HOME/job/target
J=$HOME/job; HEAD_DIR=$PWD; M=tests/models; W=rust/geometry/src/csg/topology_diagnostic.rs
sed -i "s/^\( *\)return (raw, true);/\1eprintln!(\"KEPT\");\n&/" $W
echo "RESULT markers $(grep -c "KEPT" $W) (want 1)"
build() { ( cd $2 && cargo build --profile profiling -p ifc-lite-processing --example mesh_census --example instructions_driver > $J/build-$1.log 2>&1 ); rc=$?; mkdir -p $J/$1; cp $CARGO_TARGET_DIR/profiling/examples/{mesh_census,instructions_driver} $J/$1/; echo "RESULT build $1 rc=$rc $(grep -c "Compiling ifc-lite-geometry" $J/build-$1.log) geometry"; grep "^error" $J/build-$1.log | head -3; }
git cat-file -e 61ea9ef7992afbced331d47d00b653f6cdd07967~1 2>/dev/null || git fetch -q --deepen=5 origin 61ea9ef7992afbced331d47d00b653f6cdd07967
git worktree add -q --detach $J/base 61ea9ef7992afbced331d47d00b653f6cdd07967~1
build head $HEAD_DIR && build base $J/base
cmp -s $J/head/mesh_census $J/base/mesh_census && echo "RESULT STOP same binary twice"
find $M/ara3d $M/issues -iname "*.ifc" -size +2k | sort > $J/list; mkdir -p $J/c $J/i
census() { n=$(basename "$1" .ifc | tr -cd "[:alnum:]_" | cut -c1-24)$(echo "$1" | md5sum | cut -c1-4); for s in base head; do RAYON_NUM_THREADS=1 timeout 400 $J/$s/mesh_census "$1" > $J/c/$n.$s 2> $J/c/$n.$s.err; echo $? > $J/c/$n.$s.rc; done
  [ "$(cat $J/c/$n.base.rc $J/c/$n.head.rc | tr -d "\n")" = 00 ] || { echo "RESULT census $n rc $(cat $J/c/$n.base.rc $J/c/$n.head.rc | tr "\n" " ")"; return; }
  t=$(grep -c "^KEPT" $J/c/$n.head.err); echo "$t 0 $n $1" >> $J/counts
  cmp -s $J/c/$n.base $J/c/$n.head || { node scripts/mesh-census-compare.mjs $J/c/$n.base $J/c/$n.head > $J/c/$n.cmp 2>&1; echo "RESULT changed $n rc=$? $(head -4 $J/c/$n.cmp | tr "\n" " " | cut -c1-150)"; }; }
export -f census; export J; xargs -d "\n" -P 4 -I{} bash -c "census \"\$1\"" _ {} < $J/list
echo "RESULT models $(wc -l < $J/list) measured $(wc -l < $J/counts); cuts kept unmerged per model:" $(sort -rn $J/counts | awk "\$1>0{print \$3\":\"\$1}" | head -14)
command -v valgrind > /dev/null || { (apt-get update; apt-get install -y valgrind) > $J/apt.log 2>&1 || (sudo apt-get update; sudo apt-get install -y valgrind) >> $J/apt.log 2>&1; }
command -v valgrind > /dev/null || echo "RESULT STOP no valgrind"
{ sort -rn $J/counts | awk "\$1>0" | head -6 | cut -d" " -f4-; for m in AC20-FZK-Haus duplex ISSUE_034_HouseZ; do echo "$M/ara3d/$m.ifc"; done; } | awk "!s[\$0]++" > $J/ilist
ir() { n=$(basename "$1" .ifc | tr -cd "[:alnum:]_" | cut -c1-24); timeout 1500 valgrind --tool=callgrind --callgrind-out-file=/dev/null $J/$2/instructions_driver "$1" 2>&1 | grep -oE "Collected : [0-9]+" | grep -oE "[0-9]+" > $J/i/$n.$2; }
export -f ir; export M; while read -r f; do echo "$f"; echo base; echo "$f"; echo head; done < $J/ilist | xargs -d "\n" -P 4 -n 2 bash -c "ir \"\$1\" \$2" _
for b in $J/i/*.base; do n=$(basename $b .base); echo "RESULT instructions $n $(paste $b $J/i/$n.head | awk "NF==2{printf \"%d -> %d %+.3f %%\", \$1, \$2, (\$2/\$1-1)*100}")"; done
