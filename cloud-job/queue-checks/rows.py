"""rows.py OLD NEW: elements whose census row differs. Columns: open tris coll far alt pre strict vol."""
import sys
def load(p):
    r = {}
    for l in open(p):
        if l.strip() and not l.startswith("#") and not l.startswith("model\t"):
            c = l.rstrip("\n").split("\t"); r[(c[0], c[1])] = c[2:]
    return r
a, b = load(sys.argv[1]), load(sys.argv[2])
swept = {m for m, _ in b}
diff = [k for k in a if k in b and a[k] != b[k]]
gone = [k for k in a if k not in b and k[0] in swept]; added = [k for k in b if k not in a]
print("ROWS list=%d run=%d models_in_list=%d not_swept=%d changed=%d gone=%d added=%d" % (len(a), len(b), len({m for m, _ in a}), len({m for m, _ in a} - swept), len(diff), len(gone), len(added)))
for k in diff: print("CHANGED %s #%s %s -> %s" % (k[0], k[1], " ".join(a[k]), " ".join(b[k])))
for k in gone: print("GONE %s #%s %s" % (k[0], k[1], " ".join(a[k])))
for k in added: print("ADDED %s #%s %s" % (k[0], k[1], " ".join(b[k])))
