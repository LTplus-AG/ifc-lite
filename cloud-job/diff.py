#!/usr/bin/env python3
"""diff.py base.tsv branch.tsv : every changed mesh, and a verdict."""
import sys
def rd(p):
    d={}
    for l in open(p):
        f=l.rstrip('\n').split('\t'); d[(f[0],int(f[1]),int(f[2]))]=f[3:]
    return d
a,b=rd(sys.argv[1]),rd(sys.argv[2]); ch=worse=0
print(f"meshes base {len(a)} branch {len(b)} models {len({k[0] for k in a})}/{len({k[0] for k in b})}")
for k in sorted(set(a)|set(b)):
    x,y=a.get(k),b.get(k)
    if x==y: continue
    ch+=1
    if not x or not y: print('ONLY','base' if x else 'branch',k,x or y); worse+=1; continue
    w=int(y[2])>int(x[2]) or int(y[3])>int(x[3]) or abs(float(y[4])-float(x[4]))>1e-4*max(1e-9,abs(float(x[4])))
    worse+=w
    print(f"{'WORSE' if w else 'ok   '} {k[0]} #{k[1]}.{k[2]} {x[0]} tris {x[1]}->{y[1]} open {x[2]}->{y[2]} open0.1mm {x[3]}->{y[3]} vol {x[4]}->{y[4]} area {x[5]}->{y[5]}")
print(f"CHANGED {ch} WORSE {worse}")
