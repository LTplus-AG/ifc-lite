import re, sys, collections
name, seen = None, collections.defaultdict(list)
for line in open(sys.argv[1], errors='replace'):
    m = re.match(r'test (\w+) \.\.\.', line)
    if m: name = m.group(1)
    m = re.search(r'torn rawclosed true cells (\d+) rim (\d+)', line)
    if m: seen[name].append((int(m.group(1)), int(m.group(2))))
for name, v in seen.items():
    print(f"RESULT torn merges of closed cuts in {name}: {len(v)}, with a face over 91: {sum(max(x) > 91 for x in v)}")
print("RESULT  sample cells/rim x count:", *[f"{a}/{b}x{n}" for (a, b), n in collections.Counter(seen['sample']).most_common(14)])
