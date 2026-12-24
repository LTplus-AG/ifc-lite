"""brief.py ROWS LABEL : the short result of one comparison, worst first, as RESULT lines."""
import re, sys, collections
rows = [l.rstrip('\n') for l in open(sys.argv[1], encoding='utf-8')]; lab = sys.argv[2]
c = collections.Counter(); bad = []
def two(t, l):
    m = re.search(rf' {t} (\S+)->(\S+)', l); return (float(m.group(1)), float(m.group(2)))
for l in rows:
    w = l.split()
    if len(w) < 3: continue
    c[w[1]] += 1
    short = re.sub(r'^\S+ \S+ +', '', l)
    if w[1] in ('ADDED', 'REMOVED'): bad.append((0, f'{w[1]} {short}'))
    if w[1] == 'FAILCUT' and l.endswith('MORE_FAILED'): bad.append((3, f'CUT {short}'))
    if w[1] != 'MESH': continue
    o, p = two('open10um', l); a, b = two('area', l); v, x = two('vol', l); e, f = two('open', l)
    c['closed10' if o and not p else 'opened10' if p and not o else 'fewer10' if p < o else 'more10' if p > o else 'same10'] += 1
    c['moreopen' if f > e else 'feweropen' if f < e else 'sameopen'] += 1
    dv, da = abs(x - v) / max(abs(v), 1e-9), abs(b - a) / max(a, 1e-9)
    if da > 1e-4 or dv > 1e-4: c['shape>1e-4'] += 1
    m = re.match(r'(.*) (#\S+) (\S+) item', short)
    t = f'{m.group(1).split("/")[-1][:26]} {m.group(2)} {m.group(3)} o10 {o:.0f}>{p:.0f} o {e:.0f}>{f:.0f} dA {b-a:.2g} dV {x-v:.2g}'
    if p > o: bad.append((1, 'WORSE ' + t))
    elif da > 1e-4 or dv > 1e-4: bad.append((2, 'SHAPE ' + t))
print(f'RESULT {lab} ' + ' '.join(f'{k}={v}' for k, v in sorted(c.items())))
for _, t in sorted(bad)[:24]: print('RESULT  ' + t[:118])
if len(bad) > 24: print(f'RESULT  ... {len(bad)-24} more')
