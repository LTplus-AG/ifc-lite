import collections, glob, json, os, re, sys
O = sys.argv[1]
def rows(name):
    p = f'{O}/raw/{name}.jsonl'
    return [json.loads(l) for l in open(p) if l.startswith('{')] if os.path.exists(p) else []
def group(rs):
    g = collections.defaultdict(lambda: [0, 0, 0, 0.0])
    for r in rs:
        for i, k in enumerate(('tris', 'unpaired', 'open100', 'vol')): g[r['id']][i] += r[k]
    return g
out = [open(f'{O}/log').read().strip()]
bad = [l.strip() for l in open(f'{O}/runs') if 'exit=0' not in l]
out.append('failed runs: ' + (', '.join(bad) or 'none'))
out.append('id mode: triangles, open exact, open 0.1 mm, volume m3; main | brep | corner | near')
for k in ('i098', 'rvt01', 'i021', 'soff', 'i129', 'dental', 'v5c', 'wallw'):
    for mode in ('world', 'own'):
        t = {n: group(rows(f'{n}-{mode}-{k}')) for n in ('main', 'brep', 'corner', 'near')}
        for i in sorted(set().union(*t.values())):
            f = lambda n: '{0} {1} {2} {3:.6f}'.format(*t[n][i]) if i in t[n] else 'none'
            out.append(f'{k} #{i} {mode}: {f("main")} | {f("brep")} | {f("corner")} | {f("near")}')
for new in ('corner', 'near'):
    out.append('WHOLE MODELS main -> ' + new)
    for k in ('i021', 'rvt01', 'dental', 'i129', 'soff'):
        for mode in ('world', 'own'):
            a, b = (group(rows(f'{n}-{mode}-all-{k}')) for n in ('main', new))
            both = set(a) & set(b)
            ch = [i for i in both if a[i] != b[i]]
            up = sorted((i for i in both if b[i][1] > a[i][1]), key=lambda i: a[i][1] - b[i][1])
            up100 = [i for i in both if b[i][2] > a[i][2]]
            vol = max((abs(a[i][3] - b[i][3]) for i in both), default=0)
            out.append(f'{k} {mode}: elements {len(a)}/{len(b)}, changed {len(ch)}, open exact {sum(v[1] for v in a.values())} -> {sum(v[1] for v in b.values())}, '
                       f'open 0.1 mm {sum(v[2] for v in a.values())} -> {sum(v[2] for v in b.values())}, fewer exact {sum(b[i][1] < a[i][1] for i in both)}, more exact {len(up)}, more 0.1 mm {len(up100)}, largest volume change {vol:.2e}')
            out.append('  more exact: ' + ', '.join(f'#{i} {a[i][1]}->{b[i][1]}' for i in up[:6]) + '; more 0.1 mm: ' + ', '.join(f'#{i} {a[i][2]}->{b[i][2]}' for i in up100[:6]))
out.append('CUTS that open a mesh: host, cutter, raw, consolidated = triangles, open exact/0.1 mm')
for k in ('i021', 'i098', 'soff', 'rvt01'):
    for n in ('main', 'brep', 'corner', 'near'):
        p = f'{O}/raw/{n}-world-{k}.err'
        if not os.path.exists(p): continue
        seen = 0
        for l in open(p):
            m = re.search(r'host (\S+ \S+) cutter (\S+ \S+) raw (\S+ (\d+)/\S+) conf=\S+ out (\S+ (\d+)/\S+)', l)
            if m and (int(m[4]) or int(m[6])) and seen < 8:
                out.append(f'{k} {n}: {m[1]}; {m[2]}; {m[3]}; {m[5]}'); seen += 1
text, part, n = '\n'.join(out) + '\n', '', 1
for line in text.splitlines(True):
    if len(part) + len(line) > 1700:
        open(f'{O}/part-{n:02}.txt', 'w').write(part); part, n = '', n + 1
    part += line
open(f'{O}/part-{n:02}.txt', 'w').write(part)
