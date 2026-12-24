import sys, re, collections

txt_path, rows_path = sys.argv[1], sys.argv[2]
lines = [l.rstrip('\n') for l in open(txt_path, encoding='utf-8')]
rows = [l.rstrip('\n') for l in open(rows_path, encoding='utf-8') if l.strip()]

for l in lines:
    if re.match(r'^base-new (SUMMARY|FILE|FAILCUTS|SECTION) ', l) or 'PANIC' in l or 'FILE SETS DIFFER' in l:
        print('RESULT ' + l)

elems = collections.OrderedDict()
special_subs = []

for l in rows:
    w = l.split()
    if len(w) < 4:
        continue
    kind = w[1]
    if kind == 'FAILCUT':
        print('RESULT ' + l)
        continue
    if kind in ('ADDED', 'REMOVED'):
        special_subs.append('RESULT SUB ' + l)
        m = re.match(r'^base-new (?:ADDED|REMOVED) (.*?) #(\d+)\.(\d+) (\S+)', l)
        if m:
            key = (m.group(1), int(m.group(2)), m.group(4))
            e = elems.setdefault(key, {'subs': 0, 'tb': 0, 'th': 0, 'ob': 0, 'oh': 0, 'o10b': 0, 'o10h': 0, 'vb': 0.0, 'vh': 0.0, 'ab': 0.0, 'ah': 0.0, 'kinds': set(), 'flags': set()})
            e['subs'] += 1
            e['kinds'].add(kind)
        continue
    if kind == 'ATTR':
        m = re.match(r'^base-new ATTR\s+(.*?) #(\d+)\.(\d+) (\S+)', l)
        if m:
            key = (m.group(1), int(m.group(2)), m.group(4))
            e = elems.setdefault(key, {'subs': 0, 'tb': 0, 'th': 0, 'ob': 0, 'oh': 0, 'o10b': 0, 'o10h': 0, 'vb': 0.0, 'vh': 0.0, 'ab': 0.0, 'ah': 0.0, 'kinds': set(), 'flags': set()})
            e['subs'] += 1
            e['kinds'].add('ATTR')
        continue
    if kind == 'MESH':
        m = re.match(
            r'^base-new MESH\s+(.*?) #(\d+)\.(\d+) (\S+) item=(\S+) tris (\d+)->(\d+) area (\S+)->(\S+) vol (\S+)->(\S+) open (\d+)->(\d+) open10um (\d+)->(\d+) nonman10um (\d+)->(\d+)(.*)$',
            l,
        )
        if not m:
            special_subs.append('RESULT RAW ' + l)
            continue
        fn, eid, ord_, ty, item = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4), m.group(5)
        tb, th = int(m.group(6)), int(m.group(7))
        ab, ah = float(m.group(8)), float(m.group(9))
        vb, vh = float(m.group(10)), float(m.group(11))
        ob, oh = int(m.group(12)), int(m.group(13))
        o10b, o10h = int(m.group(14)), int(m.group(15))
        nmb, nmh = int(m.group(16)), int(m.group(17))
        flags = m.group(18).strip().split() if m.group(18).strip() else []
        key = (fn, eid, ty)
        e = elems.setdefault(key, {'subs': 0, 'tb': 0, 'th': 0, 'ob': 0, 'oh': 0, 'o10b': 0, 'o10h': 0, 'vb': 0.0, 'vh': 0.0, 'ab': 0.0, 'ah': 0.0, 'kinds': set(), 'flags': set()})
        e['subs'] += 1
        e['tb'] += tb; e['th'] += th
        e['ob'] += ob; e['oh'] += oh
        e['o10b'] += o10b; e['o10h'] += o10h
        e['vb'] += vb; e['vh'] += vh
        e['ab'] += ab; e['ah'] += ah
        e['kinds'].add('MESH')
        e['flags'].update(flags)
        if tb != th or oh > ob or o10h > o10b or nmh > nmb:
            special_subs.append(
                f'RESULT DIFFSUB {fn.split("/")[-1]} #{eid}.{ord_} {ty} item={item} tris={tb}->{th}({th-tb:+d}) area={ab:.6g}->{ah:.6g} vol={vb:.6g}->{vh:.6g} open={ob}->{oh} o10={o10b}->{o10h} nm10={nmb}->{nmh} {" ".join(flags)}'
            )

print(f'RESULT TOTAL_CHANGED_ELEMS={len(elems)} SPECIAL_SUBS={len(special_subs)}')
for (fn, eid, ty), e in elems.items():
    short = fn.split('/')[-1]
    fl = ','.join(sorted(e['flags'])) or '-'
    kd = ','.join(sorted(e['kinds']))
    print(
        f'RESULT ELEM {short} #{eid} {ty} subs={e["subs"]} {kd} tris={e["tb"]}->{e["th"]}({e["th"]-e["tb"]:+d}) area={e["ab"]:.6g}->{e["ah"]:.6g} vol={e["vb"]:.6g}->{e["vh"]:.6g} open={e["ob"]}->{e["oh"]} o10={e["o10b"]}->{e["o10h"]} fl={fl}'
    )
for s in special_subs[:60]:
    print(s)
