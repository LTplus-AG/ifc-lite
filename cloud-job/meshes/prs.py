"""prs.py TAB FRAME NAME...: each version against the one before, then the second to the last against each other (the whole second PR).
Counts changed meshes and elements, lists every mesh with more open edges or less volume, and the pairs the seam step compared."""
import os, re, sys
tab, frame, *names = sys.argv[1:]
where = 'own origins' if frame == '1' else 'world'
def load(v):
    m = {}
    for x in sorted(os.listdir(f'{tab}/{v}')):
        if not x.endswith('.tsv'): continue
        for l in open(f'{tab}/{v}/{x}', encoding='utf-8'):
            c = l.rstrip('\n').split('\t')
            if c[0] == 'M': m[(x[:-4].split('__')[-1], int(c[1]), int(c[2]))] = c
    return m
D = {v: load(v) for v in names}
def pair(a, b, label):
    A, B = D[a], D[b]; ch = [k for k in sorted(set(A) | set(B)) if k not in A or k not in B or A[k][5:7] != B[k][5:7]]
    attr = [k for k in ch if k in A and k in B and A[k][5] == B[k][5]]
    rows, less = [], [0, 0.0]
    for k in ch:
        p, q = A.get(k), B.get(k); n = f'{k[0]} #{k[1]}' + (f'.{k[2]}' if k[2] else '')
        if not q: rows.append(f'GONE {n} {p[3]} volume {float(p[10]):.6g}'); continue
        if not p: rows.append(f'NEW {n} {q[3]} volume {float(q[10]):.6g} open {q[11]}/{q[13]}'); continue
        # columns 11 and 13: open edges at 1 mm and at 10 um; 12 and 14: edges used too often
        up = [f'{w} {p[i]}->{q[i]}' for i, w in ((11, 'open1mm'), (13, 'open10um'), (12, 'over1mm'), (14, 'over10um')) if int(q[i]) > int(p[i])]
        v, w = float(p[10]), float(q[10]); r = (abs(w) - abs(v)) / max(abs(v), 1e-12)
        if up: rows.append(f'MORE {n} {p[3]} ' + ' '.join(up) + f' volume {r:+.1e}')
        if r < -1e-6: rows.append(f'LESS VOLUME {n} {p[3]} {v:.7g}->{w:.7g} ({r:+.1e}) open10um {p[13]}->{q[13]}')
        elif r < 0: less[0] += 1; less[1] = min(less[1], r)
    both = [k for k in ch if k in A and k in B]
    closed = sum(int(A[k][13]) > 0 and int(B[k][13]) == 0 for k in both); fewer = sum(int(B[k][13]) < int(A[k][13]) for k in both)
    print(f'STEP {label} [{where}] meshes {len(A)}->{len(B)}: {len(ch)} changed ({len(attr)} only attributes) in {len({k[:2] for k in ch})} elements and {len({k[0] for k in ch})} models; '
          f'fewer open {fewer}, closed {closed}, listed below {len(rows)}; volume less by under 1e-6: {less[0]}, most {less[1]:.1e}')
    for r in rows: print('  ' + r)
for a, b in zip(names, names[1:]): pair(a, b, f'{a}>{b}')
if len(names) > 3: pair(names[1], names[-1], f'whole second PR {names[1]}>{names[-1]}')
for v in names:
    seen = [(int(p), x[:-8].split('__')[-1]) for x in sorted(os.listdir(f'{tab}/{v}')) if x.endswith('.err') for p in re.findall(r'^SPLITPAIRS (\d+)', open(f'{tab}/{v}/{x}', errors='replace').read(), re.M)]
    if seen: print(f'SPLIT LIMIT {v} [{where}]: {len(seen)} cuts compared, most pairs {max(seen)[0]} of 1048576 in {max(seen)[1]}, over the limit {sum(p > 1 << 20 for p, _ in seen)}: {sorted({x for p, x in seen if p > 1 << 20})}')
