"""Medians of old and new, and the median and range of the paired ratios."""
import json,re,statistics as st,sys
rows={'old':[],'new':[]}
for line in open(sys.argv[1]):
    m=re.search(r'BENCH (old|new) (\{.*\})',line)
    if m: rows[m[1]].append(json.loads(m[2]))
    elif 'BENCHNOTE' in line or 'Error' in line: print(line.strip())
print('pairs',len(rows['old']),len(rows['new']))
for key in rows['old'][0]:
    o=[r[key] for r in rows['old']]; n=[r[key] for r in rows['new']]; q=[(b/a-1)*100 for a,b in zip(o,n)]
    print(f"{key:12} old {st.median(o):9.1f} ms  new {st.median(n):9.1f} ms  paired {st.median(q):+6.1f} %  ({min(q):+.1f} .. {max(q):+.1f})")
