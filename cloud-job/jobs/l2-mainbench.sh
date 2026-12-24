# Checkout is main. First ifc-history on main, then 100,000 relations saved as IFC2X3: main against the branch, taking turns.
# The branch changes only packages/export (and one test of create), so only packages/export/src is switched.
J=$(cd "$(dirname "$0")" && pwd); H=$HOME/job; B=00bcd51360b9ae3b2948489218a0f55e8b290ecf; M=$(git rev-parse HEAD)
bash "$J/l2-history.sh"
git cat-file -e "$B^{commit}" 2>/dev/null || git fetch -q origin "$B"
echo "changed outside packages/export/src: $(git diff --name-only $M $B -- packages | grep -v '^packages/export/src/' | tr '\n' ' ')"
export OUT=$H/bench.jsonl NODE_OPTIONS='--max-old-space-size=8192 --expose-gc'; rm -f $OUT; free -g | sed -n 2p
for i in 1 2 3; do for t in $([ $((i % 2)) = 1 ] && echo main branch || echo branch main); do
  rm -rf packages/export/src; git checkout -q $([ $t = main ] && echo $M || echo $B) -- packages/export/src || exit 1
  cp "$J/l2-bench35.test.ts.txt" packages/export/src/zz-bench35.test.ts
  for shape in own shared one several edited; do
    (cd packages/export && SHAPE=$shape TREE=$t pnpm exec vitest run src/zz-bench35 > $H/b-$t-$shape-$i.log 2>&1) || { echo "RESULT bench $i $t $shape FAILED"; tail -15 $H/b-$t-$shape-$i.log; }
  done
done; done
echo "load: $(cat /proc/loadavg)"
python3 -I - $OUT <<'PY'
import json,sys,statistics as st
d={}
for l in open(sys.argv[1]):
    x=json.loads(l); d.setdefault((x['shape'],x['tree']),[]).append(x)
for k,r in sorted(d.items()):
    print('RESULT',*k,'ms',[x['ms'] for x in r],'median',st.median(m for x in r for m in x['ms']),'peakMB',[x['peak'] for x in r],'rel',r[0]['relations'],'warn',r[0]['warnings'])
PY
