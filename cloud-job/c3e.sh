#!/bin/bash
# C3 census, one compact block: measurement only.
bash "$(dirname "$0")/c3c.sh" >/dev/null 2>&1
cd $HOME/err && python3 -I - pinned.tsv base.tsv draft.tsv > short.txt 2>&1 <<'PY'
import sys,re
def load(p):
    d={}
    for l in open(p):
        if l.startswith('#') or not l.strip(): continue
        f=l.rstrip('\n').split('\t'); d[(f[0],f[1])]=f
    return d
pin,base,draft=[load(p) for p in sys.argv[1:]]
N='rep open tris coll far alt pre strict vol'.split()
def short(m): return re.sub(r'\.ifc$','',m.split('/')[-1])[:9]
def show(a,b,tag):
    ks=[k for k in sorted(set(a)|set(b)) if a.get(k)!=b.get(k)]
    print('==',tag,len(ks))
    for k in ks:
        o,n=a.get(k),b.get(k)
        if not o or not n: print(short(k[0]),k[1],'row only on one side'); continue
        print(short(k[0]),k[1],' '.join(f'{N[i-2] if i-2<len(N) else i}:{o[i]}>{n[i]}' for i in range(2,len(o)) if o[i]!=n[i]))
show(base,draft,'BASE>DRAFT'); show(pin,base,'PINNED>BASE')
PY
cat short.txt
