"""Medians of the three versions, and the paired difference of the new one from main."""
import collections,json,re,statistics as st,sys
rows=collections.defaultdict(lambda: collections.defaultdict(list))
for line in open(sys.argv[1]):
    m=re.search(r'(BENCH|ONEELEMENT) (main|before|new) (\{.*\})',line)
    if m:
        for key,value in json.loads(m[3]).items():
            if value is not None: rows[(m[1],key)][m[2]].append(value)
    elif 'BENCHNOTE' in line or 'Error' in line: print(line.strip())
def ms(values): return f"{st.median(values):10.2f}" if values else '         -'
for (kind,key),v in rows.items():
    d=[b-a for a,b in zip(v['main'],v['new'])]
    print(f"{kind:10} {key:20} main {ms(v['main'])}  before {ms(v['before'])}  new {ms(v['new'])} ms  runs {len(v['main'])}/{len(v['before'])}/{len(v['new'])}"
          + (f"  new-main {st.median(d):+9.2f} ({min(d):+.2f} .. {max(d):+.2f})" if d else ''))
