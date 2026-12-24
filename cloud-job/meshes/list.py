"""list.py TAB BASE NAME... : every mesh that differs from BASE in any version, one row each, and the failed cuts per version and model
from the 'stats' row. The F rows are not used: they only hold elements with openings.
Row: model letter #element.item base open/area/volume, then per version open/area change/volume change; = means as base."""
import re, sys, os
tab, base, *names = sys.argv[1:]
def load(v):
    m, f = {}, {}
    for x in sorted(os.listdir(f'{tab}/{v}')):
        if not x.endswith('.tsv'): continue
        for l in open(f'{tab}/{v}/{x}', encoding='utf-8'):
            c = l.rstrip('\n').split('\t')
            if c[0] == 'M': m[(x[:-4], int(c[1]), int(c[2]))] = (c[5], c[6], int(c[13]), float(c[9]), float(c[10]))
            elif c[0] == 'S' and 'csg_failures=' in l:
                f[x[:-4]] = tuple(int(re.search(rf'\b{w}=(\d+)', l).group(1)) for w in ('csg_failures', 'products_with_failures'))
    return m, f
D = {v: load(v) for v in [base, *names]}; mb, fb = D[base]
for v in [base, *names]:
    f = D[v][1]; i = [n for k, n in f.items() if 'ISSUE_021' in k]
    print(f'FAILED CUTS {v}: {sum(n[0] for n in f.values())} in {sum(n[1] for n in f.values())} elements, {len(f)} models counted; ISSUE_021: {i[0] if i else None}')
for k in sorted(fb):
    if any(D[v][1].get(k) != fb[k] for v in names): print(f'CUTS {k.split("__")[-1][:40]} (cuts, elements) {base}={fb[k]} ' + ' '.join(f'{v}={D[v][1].get(k)}' for v in names))
keys = sorted({k for v in names for k in set(mb) | set(D[v][0]) if (mb.get(k) or (0, 0))[:2] != (D[v][0].get(k) or (0, 0))[:2]})
models = sorted({k[0] for k in keys}); let = {m: chr(65 + i) if i < 26 else f'Z{i}' for i, m in enumerate(models)}
print('ROWS ' + str(len(keys)) + ' order: ' + ' '.join([base, *names]))
for m in models: print(f'MODEL {let[m]} {m.split("__")[-1]}')
for k in keys:
    b = mb.get(k); r = [f'{let[k[0]]}#{k[1]}' + (f'.{k[2]}' if k[2] else ''), f'{b[2]}/{b[3]:.7g}/{b[4]:.7g}' if b else 'none']
    for v in names:
        h = D[v][0].get(k)
        r.append('gone' if b and not h else 'none' if not h else f'{h[2]}/{h[3]:.7g}/{h[4]:.7g}' if not b else '=' if b[:2] == h[:2] else f'{h[2]}/{h[3]-b[3]:+.2g}/{h[4]-b[4]:+.2g}')
    print(' '.join(r))
