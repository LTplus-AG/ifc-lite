"""compare.py BASE_DIR HEAD_DIR LABEL [--list N]: item by item. Writes LABEL.changed (models) in cwd."""
import sys, os, collections
base, head, label = sys.argv[1:4]
FAILS = {}
limit = int(sys.argv[5]) if len(sys.argv) > 5 else 400
def load(p):
    sec, mesh, order = {}, {}, []; FAILS[p] = {}
    for l in open(p, encoding='utf-8'):
        c = l.rstrip('\n').split('\t')
        if c[0] == 'S': sec[c[1]] = (c[2], c[3], c[4] if len(c) > 4 else '')
        elif c[0] == 'F': FAILS[p][c[1]] = (c[2], int(c[3]), c[4])
        elif c[0] == 'M': mesh[(int(c[1]), int(c[2]))] = c; order.append((c[1], c[2], c[6]))
    return sec, mesh, order
fb, fh = sorted(f for f in os.listdir(base) if f.endswith('.tsv')), sorted(f for f in os.listdir(head) if f.endswith('.tsv'))
only = os.environ.get('ONLY_COMMON') == '1'
if fb != fh and not only: print(f'{label} FILE SETS DIFFER base={len(fb)} head={len(fh)}: {sorted(set(fb)^set(fh))[:20]}')
files = sorted(set(fb) & set(fh))
tot = collections.Counter(); changed_m, changed_s, rows, secs, per = [], [], [], [], {}
worse = collections.Counter(); fails = []
for f in files:
    (sb, mb, ob), (sh, mh, oh) = load(f'{base}/{f}'), load(f'{head}/{f}')
    name = f[:-4].replace('__', '/')
    tot['meshes_base'] += len(mb); tot['meshes_head'] += len(mh)
    tb, th = sum(int(m[7]) for m in mb.values()), sum(int(m[7]) for m in mh.values())
    tot['tris_base'] += tb; tot['tris_head'] += th
    n = 0
    for k in sorted(set(mb) | set(mh)):
        b, h = mb.get(k), mh.get(k)
        if b and h and b[5:7] == h[5:7]: continue
        n += 1
        if not b or not h:
            x = b or h; kind = 'ADDED' if h else 'REMOVED'
            if b: worse['removed mesh'] += 1
            rows.append(f'{label} {kind} {name} #{k[0]}.{k[1]} {x[3]} item={x[4]} tris={x[7]} area={float(x[9]):.6g} vol={float(x[10]):.6g} open={x[11]} open10um={x[13]}'); continue
        if b[5] == h[5]:
            rows.append(f'{label} ATTR   {name} #{k[0]}.{k[1]} {b[3]} item={b[4]} positions, indices and origin identical; normals, colour or attributes differ'); tot['attr_only'] += 1; continue
        flags = []
        if int(h[11]) > int(b[11]) : flags.append('MORE_OPEN')
        if int(h[13]) > int(b[13]) : flags.append('MORE_OPEN_10UM')
        if int(h[12]) > int(b[12]) or int(h[14]) > int(b[14]): flags.append('MORE_NONMANIFOLD')
        if int(h[7]) < int(b[7]): flags.append('FEWER_TRIS')
        vb, vh, ab, ah = float(b[10]), float(h[10]), float(b[9]), float(h[9])
        if abs(vh - vb) > 1e-6 * max(abs(vb), abs(vh), 1e-9): flags.append('VOLUME')
        if ab and abs(ah - ab) > 1e-6 * ab: flags.append('AREA')
        for x in flags: worse[x] += 1
        rows.append(f'{label} MESH   {name} #{k[0]}.{k[1]} {b[3]} item={b[4]} tris {b[7]}->{h[7]} area {ab:.9g}->{ah:.9g} vol {vb:.9g}->{vh:.9g} open {b[11]}->{h[11]} open10um {b[13]}->{h[13]} nonman10um {b[14]}->{h[14]} {" ".join(flags)}')
    qb, qh = FAILS[f'{base}/{f}'], FAILS[f'{head}/{f}']
    for k in sorted(set(qb) | set(qh), key=int):
        b0, h0 = qb.get(k, ('', 0, '')), qh.get(k, ('', 0, ''))
        if b0[1] != h0[1]: fails.append(f'{label} FAILCUT {name} #{k} {b0[0] or h0[0]} {b0[1]}->{h0[1]} {h0[2] or b0[2]}' + (' MORE_FAILED' if h0[1] > b0[1] else ''))
    if ob != oh and n == 0: rows.append(f'{label} ORDER  {name} same meshes, other output order'); n = 1
    if n: changed_m.append(name); per[name] = (n, tb, th)
    for s in sorted(set(sb) | set(sh)):
        if sb.get(s) != sh.get(s):
            secs.append((name, s, sb.get(s), sh.get(s)))
            if name not in changed_s: changed_s.append(name)
    for s in sh:
        if s.startswith('PANIC'): print(f'{label} {s} head {name}')
    for s in sb:
        if s.startswith('PANIC'): print(f'{label} {s} base {name}')
print(f'{label} SUMMARY files={len(files)} meshes {tot["meshes_base"]}->{tot["meshes_head"]} triangles {tot["tris_base"]}->{tot["tris_head"]} differing_meshes={len(rows)} (attribute only {tot["attr_only"]}) in {len(changed_m)} files; differing sections={len(secs)} in {len(changed_s)} files; flags={dict(worse)}')
for m, (n, tb, th) in per.items(): print(f'{label} FILE {m} differing={n} triangles {tb}->{th}')
print(f'{label} FAILCUTS elements changed={len(fails)} more={sum(x.endswith("MORE_FAILED") for x in fails)}')
for r in fails: print(r)
for r in rows[:limit]: print(r)
if len(rows) > limit: print(f'{label} ... {len(rows)-limit} more rows in {label}.rows')
for x in secs: print(f'{label} SECTION {x[0]} {x[1]} {x[2]} -> {x[3]}')
open(f'{label}.rows', 'w').write('\n'.join(rows + fails) + '\n')
open(f'{label}.changed', 'w').write(''.join(m + '\n' for m in sorted(set(changed_m))))
open(f'{label}.changed_all', 'w').write(''.join(m + '\n' for m in sorted(set(changed_m) | set(changed_s))))
open(f'{label}.sections', 'w').write(''.join(f'{x[0]}\t{x[1]}\n' for x in secs))
sys.exit(1 if rows or secs else 0)
