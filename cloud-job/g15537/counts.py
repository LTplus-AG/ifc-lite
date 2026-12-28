import json, sys, re
def load(p):
    d = json.load(open(p))
    m = d["meshes"]
    rows = sorted((x.get("express_id"), x.get("ifc_type"), len(x["positions"]) // 3, len(x["indices"]) // 3, x) for x in m) if False else sorted(
        ((x.get("express_id"), x.get("ifc_type"), len(x["positions"]) // 3, len(x["indices"]) // 3, x.get("origin"), x["positions"], x["indices"]) for x in m), key=lambda r: (r[0] or 0, r[2], r[3]))
    return d, rows
(da, a), (db, b) = load(sys.argv[1]), load(sys.argv[2])
for n, r in (("main", a), ("head", b)):
    print(f"{n}: meshes={len(r)} vertices={sum(x[2] for x in r)} triangles={sum(x[3] for x in r)}")
same = [x[:4] for x in a] == [x[:4] for x in b]
print("per-mesh (express_id,type,vertices,triangles) equal:", same)
if same:
    moved = 0
    for x, y in zip(a, b):
        dp = max((abs(p - q) for p, q in zip(x[5], y[5])), default=0)
        if dp or x[4] != y[4] or x[6] != y[6]:
            moved += 1
            if moved <= 6:
                print(f"  #{x[0]} {x[1]} max_position_delta={dp:.9g} origin_main={x[4]} origin_head={y[4]} indices_equal={x[6]==y[6]}")
    print("meshes with any position/origin/index difference:", moved)
def walk(x, y, path, out):
    if len(out) >= 8 or path.endswith("_ms") or "point_cache" in path: return
    if isinstance(x, dict) and isinstance(y, dict):
        for k in sorted(set(x) | set(y)): walk(x.get(k), y.get(k), f"{path}.{k}", out)
    elif x != y: out.append(f"{path}: {str(x)[:60]} -> {str(y)[:60]}")
for k in sorted(set(da) | set(db)):
    if k == "meshes": continue
    out = []; walk(da.get(k), db.get(k), k, out)
    for line in out: print("  other:", line)
open(sys.argv[3], "w").write("1" if same else "0")
