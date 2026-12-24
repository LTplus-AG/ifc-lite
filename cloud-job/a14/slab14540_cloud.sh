#!/bin/bash
# slab14540: openings of one slab part, ifc-lite A/B/C against IfcOpenShell and the authored volume. Changes no product code, pushes nothing.
# Start in a checkout of LTplus-AG/ifc-lite:   PART=<A|BC|IOS|all> W=<empty dir> bash slab14540_cloud.sh
set -uo pipefail
PART=${PART:-all}; W=${W:-/tmp/slab14540-$PART}; REPO=$(git rev-parse --show-toplevel) || exit 2
LIMIT=${LIMIT_MIN:-68}; T0=$SECONDS; mkdir -p "$W"; W=$(readlink -f "$W"); rm -f "$W/done" "$W/short.txt" "$W/failed"; : > "$W/progress"
say(){ echo "$(date -u +%H:%M:%S) $*" | tee -a "$W/progress"; }
bad(){ echo "$*" >> "$W/failed"; say "FAILED $*"; }
left(){ local l=$((LIMIT*60-(SECONDS-T0)-150)); [ $l -lt 5 ] && l=5; echo $l; }
finish(){ rc=$?; [ -s "$W/short.txt" ] || { echo "RESULT no table; failed steps: $(tr '\n' ';' < "$W/failed" 2>/dev/null)"; tail -c 1500 "$W"/*.log 2>/dev/null; } | head -c 4900 > "$W/short.txt"; say "end rc=$rc"; touch "$W/done"; }
trap finish EXIT; trap 'exit 143' TERM INT
mkdir -p "$W/py" "$W/input" "$W/cache"; IFC=$W/input/slab-part-openings.ifc
export CARGO_TERM_COLOR=never OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
cat > "$W/py/model.py" <<'EOF_model.py'
"""Own STEP reader for this file: host profile and every opening solid as prisms in the part's local frame (mm).
No ifcopenshell / ifc-lite code."""
import re, math, numpy as np
from shapely.geometry import Polygon
REC = re.compile(rb"^#(\d+)=([A-Z0-9]+)\((.*)\);\s*$")
def toks(s):
    out, st, i = [], [], 0; cur = out
    while i < len(s):
        c = s[i]
        if c == "(": n = []; cur.append(n); st.append(cur); cur = n; i += 1
        elif c == ")": cur = st.pop(); i += 1
        elif c in ", ": i += 1
        elif c == "'":
            j = i + 1
            while s[j] != "'": j += 1
            cur.append(s[i:j+1]); i = j + 1
        else:
            j = i
            while j < len(s) and s[j] not in ",()": j += 1
            t = s[i:j]
            if j < len(s) and s[j] == "(" and t.startswith("IFC"):
                n = [t]; cur.append(n); st.append(cur); cur = n; i = j + 1; continue
            if t[0] == "#": cur.append(("#", int(t[1:])))
            elif t[0] in "-0123456789": cur.append(float(t))
            else: cur.append(t)
            i = j
    return out
class Model:
    def __init__(s, path):
        s.e = {}
        for l in open(path, "rb"):
            m = REC.match(l.strip())
            if m: s.e[int(m[1])] = (m[2].decode(), m[3].decode())
        s.c = {}
    def __getitem__(s, r):
        i = r[1] if isinstance(r, tuple) else r
        if i not in s.c: s.c[i] = (s.e[i][0], toks(s.e[i][1]))
        return s.c[i]
    def ids(s, t): return [i for i, v in s.e.items() if v[0] == t]
    def a2p3(s, r):
        t, a = s[r]; o = np.array(s[a[0]][1][0]); 
        z = np.array(s[a[1]][1][0]) if a[1] != "$" else np.array([0., 0, 1]); x = np.array(s[a[2]][1][0]) if a[2] != "$" else np.array([1., 0, 0])
        z = z / np.linalg.norm(z); x = x - z * (x @ z); x /= np.linalg.norm(x)
        M = np.eye(4); M[:3, 0], M[:3, 1], M[:3, 2], M[:3, 3] = x, np.cross(z, x), z, o; return M
    def place(s, r):
        t, a = s[r]; M = s.a2p3(a[1]); return M if a[0] == "$" else s.place(a[0]) @ M
    def rel_place(s, r, stop):
        """placement chain down to (excluding) local placement `stop`, exact without the large project offset"""
        if r[1] == stop: return np.eye(4)
        t, a = s[r]; return s.rel_place(a[0], stop) @ s.a2p3(a[1])
    def ring(s, r, arcn):
        t, a = s[r]; assert t == "IFCINDEXEDPOLYCURVE"; p = s[a[0]][1][0]
        if a[1] == "$": pts = p
        else:
            pts = []
            for seg in a[1]:
                ix = [int(k) for k in seg[1]]
                q = [p[k - 1] for k in ix]
                if seg[0] == "IFCARCINDEX" and arcn: q = arc(*q, arcn)
                pts += q if not pts else q[1:]
        pts = [tuple(x) for x in pts]
        return pts[:-1] if pts[0] == pts[-1] else pts
    def solids(s, pds, arcn):
        for rep in s[pds][1][2]:
            t, a = s[rep]
            for it in a[3]:
                t, b = s[it]; assert t == "IFCEXTRUDEDAREASOLID", t
                prof = s[b[0]]; rings = [s.ring(prof[1][2], arcn)] + ([s.ring(h, arcn) for h in prof[1][3]] if prof[0].endswith("VOIDS") else [])
                yield it[1], rings, s.a2p3(b[1]), np.array(s[b[2]][1][0]), b[3]
def arc(p, q, r, n):
    (ax, ay), (bx, by), (cx, cy) = p, q, r
    d = 2 * (ax*(by-cy) + bx*(cy-ay) + cx*(ay-by)); a2, b2, c2 = ax*ax+ay*ay, bx*bx+by*by, cx*cx+cy*cy
    ux, uy = (a2*(by-cy)+b2*(cy-ay)+c2*(ay-by))/d, (a2*(cx-bx)+b2*(ax-cx)+c2*(bx-ax))/d
    R = math.hypot(ax-ux, ay-uy); t0, t1, t2 = (math.atan2(y-uy, x-ux) for x, y in (p, q, r))
    ccw = (t1 - t0) % (2*math.pi) < (t2 - t0) % (2*math.pi)
    sw = (t2 - t0) % (2*math.pi) if ccw else -((t0 - t2) % (2*math.pi))
    return [p] + [(ux + R*math.cos(t0 + sw*k/n), uy + R*math.sin(t0 + sw*k/n)) for k in range(1, n)] + [r]
def prism(M, rings, d, depth):
    ax = M[:3, :3] @ d; assert abs(abs(ax[2]) - 1) < 1e-12, ax
    f = lambda r: [tuple((M @ np.array([x, y, 0, 1]))[:2]) for x, y in r]
    z0 = M[2, 3]; z1 = z0 + ax[2] * depth
    assert abs(M[2, 0]) < 1e-12 and abs(M[2, 1]) < 1e-12
    return Polygon(f(rings[0]), [f(r) for r in rings[1:]]), min(z0, z1), max(z0, z1)
def load(path, arcn=256):
    m = Model(path); slab, part = m.ids("IFCSLAB")[0], m.ids("IFCBUILDINGELEMENTPART")[0]
    pa = m[part][1]; base = pa[5][1]
    (hid, rings, M, d, dep), = m.solids(pa[6], arcn); host = prism(M, rings, d, dep)
    slabpl = m[slab][1][5][1]
    Mrel = m.rel_place(pa[5], slabpl)      # part placement below the slab's
    ops = []
    for rv in m.ids("IFCRELVOIDSELEMENT"):
        a = m[rv][1]; assert a[4][1] == slab; o = m[a[5]][1]
        P = np.linalg.inv(Mrel) @ m.rel_place(o[5], slabpl)
        for it, r, M, d, dep in m.solids(o[6], arcn): ops.append((a[5][1], it, *prism(P @ M, r, d, dep)))
    return dict(model=m, slab=slab, part=part, host_item=hid, host=host, ops=ops, world=m.place(pa[5]), slab_rep=m[slab][1][6])
EOF_model.py
cat > "$W/py/expected.py" <<'EOF_expected.py'
import sys, os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import load
from collections import Counter
from shapely import union_all, set_precision, STRtree
from shapely.validation import explain_validity
def volume(D, grid=None, snapz=1e-6):
    H, hz0, hz1 = D["host"]; ops = D["ops"]
    g = (lambda p: set_precision(p, grid)) if grid else (lambda p: p)
    Hg = g(H); zs = sorted({hz0, hz1} | {z for o in ops for z in o[3:5] if hz0 < z < hz1})
    lv = [zs[0]]
    for z in zs[1:]:
        if z - lv[-1] > snapz: lv.append(z)
    lv[-1] = hz1; polys = [g(o[2]) for o in ops]; rem = 0; cells = []
    for a, b in zip(lv, lv[1:]):
        mid = (a + b) / 2; act = [p for p, o in zip(polys, ops) if o[3] < mid < o[4]]
        U = union_all(act, grid_size=grid) if act else None
        R = U.intersection(Hg, grid_size=grid) if act else None
        rem += (R.area if act else 0) * (b - a); cells.append((a, b, R))
    return Hg.area * (hz1 - hz0) / 1e9, rem / 1e9, cells
if __name__ == "__main__":
    for n in (256, 4096, 2, 0):
        D = load(sys.argv[1], n); 
        if n == 256:
            H, a, b = D["host"]; print("slab representation:", D["slab_rep"], "| host", D["host_item"], "z", a, b, "area m2", H.area/1e6, explain_validity(H), "holes", len(H.interiors), "bounds", H.bounds)
            print("opening products", len({o[0] for o in D["ops"]}), "solids", len(D["ops"]), "invalid", [(o[1], explain_validity(o[2])) for o in D["ops"] if not o[2].is_valid])
            print("z ranges", Counter((round(o[3], 3), round(o[4], 3)) for o in D["ops"]).most_common(30))
            print("sum of single clipped volumes", sum(o[2].intersection(H).area * max(0, min(b, o[4]) - max(a, o[3])) for o in D["ops"]) / 1e9)
        for grid in (None, 1e-4, 1e-2) if n == 256 else (None,):
            h, r, c = volume(D, grid); print(f"arcs/{n} grid {grid}: host {h:.9f} removed {r:.9f} EXPECTED {h-r:.9f} m3  levels {len(c)}")
EOF_expected.py
cat > "$W/py/openings.py" <<'EOF_openings.py'
import sys, os, json; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import load
from collections import Counter, defaultdict
from shapely import STRtree
D = load(sys.argv[1]); H, a, b = D["host"]; bd = H.boundary; ops = D["ops"]; out = []
polys = [o[2] for o in ops]; T = STRtree(polys)
for i, (op, it, p, lo, hi) in enumerate(ops):
    cl = p.intersection(H).area; h = min(b, hi) - max(a, lo)
    nb = [(ops[j][1], round(p.distance(polys[j]), 4), round(p.intersection(polys[j]).area, 6)) for j in T.query(p.buffer(1)) if j != i and min(hi, ops[j][4]) >= max(lo, ops[j][3])]
    through = lo <= a + 1e-6 and hi >= b - 1e-6
    out.append(dict(opening=op, item=it, z=[round(float(lo), 3), round(float(hi), 3)], area=p.area, npts=len(p.exterior.coords) - 1, clipped=cl, volume=cl * h / 1e9, dist_boundary=bd.distance(p), near=nb,
        kind="nothing to remove" if cl < 1 else "hole" if through else "cavity" if p.within(H) and bd.distance(p) > 0 and lo > a and hi < b else "breaches side"))
json.dump(out, open(sys.argv[2], "w"))
print(Counter(o["kind"] for o in out)); by = defaultdict(set); [by[o["opening"]].add(o["kind"]) for o in out]
print("products", Counter(tuple(sorted(v)) for v in by.values())); print("solids per opening", sorted(Counter(Counter(o["opening"] for o in out).values()).items()))
print("areas mm2 / npts", Counter((round(o["area"]), o["npts"], tuple(o["z"])) for o in out).most_common(12))
print("removed", sum(o["volume"] for o in out)); print("min boundary dist of cavities", sorted(o["dist_boundary"] for o in out if o["kind"] == "cavity")[:8])
near = [(o["item"], n) for o in out for n in o["near"]]; print("pairs closer than 1mm, same z", len(near) // 2, near[:6], "max overlap", max([n[2] for _, n in near], default=0))
gaps = sorted(p.distance(polys[j]) for i, p in enumerate(polys) if ops[i][4]-ops[i][3] < 300 for j in [T.query_nearest(p, exclusive=True)[0]]); print("nearest gap min/median/max", gaps[0], gaps[len(gaps)//2], gaps[-1])
for o in out:
    if o["kind"] != "cavity" or o["z"][0] != -300: print({k: v for k, v in o.items() if k != "near"}, "sym diff to nearest profile hole mm2:", min(__import__("shapely").Polygon(r).symmetric_difference(polys[[x[1] for x in ops].index(o["item"])]).area for r in H.interiors))
EOF_openings.py
cat > "$W/py/analyze.py" <<'EOF_analyze.py'
"""analyze.py <ifc> <mesh.json> <openings.json> <out.json> : metrics in the part's local frame (mm in, m out)"""
import sys, os, json, re, numpy as np; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from collections import Counter, defaultdict
from scipy.spatial import cKDTree
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
import shapely
from model import load
def meshes(d, D):
    """product id -> list of (verts mm local, tris)"""
    out = defaultdict(list); W = D["world"]; R, t = W[:3, :3], W[:3, 3]
    if "products" in d:
        for k, r in d["products"].items():
            if r.get("faces"): out[int(k)].append((np.array(r["verts"]).reshape(-1, 3) * 1000, np.array(r["faces"]).reshape(-1, 3)))
            else: out[int(k)]
        return out
    fr = d["frame"]; n = [float(x) for x in re.findall(r"-?\d+(?:\.\d+)?(?:e-?\d+)?", fr)]
    anchor = np.array(n[-3:]) if "ModelRtc" in fr else np.zeros(3); assert "SiteLocal" not in fr, fr
    for m in d["meshes"]:
        p = np.array(m["positions"], np.float32).astype(float).reshape(-1, 3) + np.array(m["origin"])
        p = ((anchor - t / 1000) + p) * 1000 @ R
        out[m["id"]].append((p, np.array(m["indices"]).reshape(-1, 3)))
    return out
def weld(v, tol):
    pr = cKDTree(v).query_pairs(tol, output_type="ndarray"); n = len(v)
    return connected_components(coo_matrix((np.ones(len(pr)), (pr[:, 0], pr[:, 1])), (n, n)), directed=False)[1]
def tri_vol(v, f):
    c = v.mean(0); a, b, d = (v[f[:, i]] - c for i in range(3)); return np.einsum("ij,ij->i", a, np.cross(b, d)) / 6e9
def topo(v, f, tol):
    L = weld(v, tol); g = L[f]; ok = (g[:, 0] != g[:, 1]) & (g[:, 1] != g[:, 2]) & (g[:, 0] != g[:, 2]); g = g[ok]
    e = np.vstack([g[:, [0, 1]], g[:, [1, 2]], g[:, [2, 0]]]); lo, hi = e.min(1), e.max(1); s = np.where(e[:, 0] < e[:, 1], 1, -1)
    u, inv, cnt = np.unique(np.stack([lo, hi], 1), axis=0, return_inverse=True, return_counts=True); inv = inv.ravel()
    net = np.zeros(len(u)); np.add.at(net, inv, s); n = L.max() + 1
    lab = connected_components(coo_matrix((np.ones(len(e)), (lo, hi)), (n, n)), directed=False)[1]
    fl = np.full(len(f), -1); fl[ok] = lab[g[:, 0]]; es = lab[u[:, 0]]
    V, A = tri_vol(v, f), np.linalg.norm(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), axis=1) / 2e6
    sh = []
    for k in np.unique(fl[fl >= 0]):
        m = fl == k; vs = v[f[m]].reshape(-1, 3); em = es == k
        sh.append(dict(tris=int(m.sum()), vol=float(V[m].sum()), area=float(A[m].sum()), open=int((cnt[em] == 1).sum()), unbalanced=int((net[em] != 0).sum()), nonmanifold=int((cnt[em] > 2).sum()), lo=vs.min(0).round(3).tolist(), hi=vs.max(0).round(3).tolist()))
    # open edges that remain when T-junctions are allowed for are not computed here
    return dict(collapsed=int((~ok).sum()), open_edges=int((cnt == 1).sum()), unbalanced_edges=int((net != 0).sum()), same_direction=int(((cnt == 2) & (net != 0)).sum()), nonmanifold_edges=int((cnt > 2).sum()), shells=sh)
def columns(v, f, pts):
    """signed vertical crossings per point: list of (z, +1 up-facing / -1 down-facing)"""
    T = v[f]; a, b, c = T[:, 0], T[:, 1], T[:, 2]; ar = (b[:, 0]-a[:, 0])*(c[:, 1]-a[:, 1]) - (b[:, 1]-a[:, 1])*(c[:, 0]-a[:, 0]); k = np.abs(ar) > 1e-3; a, b, c, ar = a[k], b[k], c[k], ar[k]
    x0, x1 = np.minimum(np.minimum(a[:, 0], b[:, 0]), c[:, 0]), np.maximum(np.maximum(a[:, 0], b[:, 0]), c[:, 0]); y0, y1 = np.minimum(np.minimum(a[:, 1], b[:, 1]), c[:, 1]), np.maximum(np.maximum(a[:, 1], b[:, 1]), c[:, 1]); out = []
    for x, y in pts:
        q = np.nonzero((x0 <= x) & (x <= x1) & (y0 <= y) & (y <= y1))[0]; A, B, C, r = a[q], b[q], c[q], ar[q]
        w0 = ((B[:, 0]-x)*(C[:, 1]-y) - (B[:, 1]-y)*(C[:, 0]-x)) / r; w1 = ((C[:, 0]-x)*(A[:, 1]-y) - (C[:, 1]-y)*(A[:, 0]-x)) / r; w2 = 1 - w0 - w1
        h = (w0 >= 0) & (w1 >= 0) & (w2 >= 0); z = w0*A[:, 2] + w1*B[:, 2] + w2*C[:, 2]; out.append(sorted(zip(z[h].tolist(), np.sign(r[h]).astype(int).tolist())))
    return out
wind = lambda c, z: sum(s for h, s in c if h > z)
def openings(v, f, ops, D):
    rng = np.random.default_rng(7); gp = {o[1]: o[2] for o in D["ops"]}; res = {}
    for o in ops:
        lo, hi = o["z"]; P = gp[o["item"]]; q = np.array(P.exterior.coords)[:4]; ct = q.mean(0); mid = (max(lo, -400) + min(hi, 0)) / 2
        if o["kind"] == "nothing to remove":
            x0, y0, x1, y1 = P.bounds; pts = []; 
            while len(pts) < 30:
                p = rng.uniform((x0, y0), (x1, y1))
                if P.buffer(-20).contains(shapely.Point(p)): pts.append(p)
        else: pts = [ct + (q[i] - ct) * u + (q[(i+1) % 4] - ct) * w for i, (u, w) in enumerate([(.03, .011), (.71, .2), (.13, .8), (.55, .37), (.47, .461)][:4])] + [ct + (q[0]-ct) * .93 + (q[1]-ct) * .031]
        cs = columns(v, f, pts); st = []
        for c in cs:
            w = [wind(c, mid + d * (hi - lo) * .45) if o["kind"] == "cavity" else wind(c, z) for d, z in ((-1, -390), (0, -200), (1, -10))]
            below, above = wind(c, -399), wind(c, -1)
            if o["kind"] == "cavity":
                if all(x == 0 for x in w): st.append("cavity" if below == above == 1 else "hole" if below == above == 0 else f"open/{below},{above}")
                elif all(x == 1 for x in w): st.append("missing")
                else: st.append("winding " + ",".join(map(str, w)))
            else: st.append("empty" if not any(w) else "winding " + ",".join(map(str, w)))
        z = [round(h, 2) for h, _ in cs[0]]; res[o["item"]] = dict(state=st[0] if len(set(st)) == 1 else "mixed: " + "|".join(sorted(set(st))), opening=o["opening"], z=z)
    return res
def field(v, f, D, ops, step=397.3):
    """winding away from the openings: material should be 1 in the profile, 0 outside"""
    H, _, _ = D["host"]; U = shapely.union_all([o[2] for o in D["ops"] if o[4] - o[3] < 300]); x0, y0, x1, y1 = H.bounds
    X, Y = np.meshgrid(np.arange(x0 - 500, x1 + 500, step), np.arange(y0 - 500, y1 + 500, step)); P = np.stack([X.ravel(), Y.ravel()], 1); sp = shapely.points(P)
    keep = shapely.distance(sp, H.boundary) > 5; keep &= shapely.distance(sp, shapely.boundary(U)) > 5; P, sp = P[keep], sp[keep]; shapely.prepare([H, U]); inH, inU = shapely.contains(H, sp), shapely.contains(U, sp)
    c = Counter(); bad = []
    for p, h, u, col in zip(P, inH, inU, columns(v, f, P)):
        w = tuple(wind(col, z) for z in (-360, -200, -50)); k = "inside, no former" if h and not u else "former" if h else "outside"; c[f"{k}: {w}"] += 1
        if w != {"former": (1, 0, 1), "outside": (0, 0, 0)}.get(k, (1, 1, 1)): bad.append([*p.round(1).tolist(), k, w])
    return dict(count=dict(c), bad=len(bad), examples=bad[:15])
def arcseg(v, path, D):
    """how many equal chords the mesh uses for the host's one authored arc, and the expected volume with that many"""
    fine = load(path, 720)["host"][0]; raw = load(path, 1)["host"][0]; full = {tuple(np.round(p, 6)) for r in fine.interiors for p in r.coords}; few = {tuple(np.round(p, 6)) for r in raw.interiors for p in r.coords}
    arc_pts = np.array(sorted(full - few)); vz = np.unique(np.round(v[np.abs(v[:, 2]) < 1, :2], 2), axis=0); A = shapely.union_all(shapely.points(arc_pts)); 
    k = cKDTree(arc_pts).query(vz)[0] < 6.0; hit = vz[k]
    c, R = circle(arc_pts); on = np.abs(np.linalg.norm(hit - c, axis=1) - R) < 0.05; n = int(on.sum()) - 1
    H, a, b = load(path, n)["host"]; return n, round(H.area * (b - a) / 1e9 - sum(o[2].area * (o[4] - o[3]) for o in D["ops"] if o[4] - o[3] < 300) / 1e9, 6)
def circle(p):
    M = np.c_[2 * p, np.ones(len(p))]; x = np.linalg.lstsq(M - np.r_[2 * p.mean(0), 0], (np.sum((p - p.mean(0)) ** 2, axis=1)), rcond=None)[0]; return x[:2] + p.mean(0), float(np.sqrt(x[2] + x[0] ** 2 + x[1] ** 2))
if __name__ == "__main__":
    D = load(sys.argv[1]); d = json.load(open(sys.argv[2])); ops = json.load(open(sys.argv[3])); R = {k: d.get(k) for k in ("manifest_dir", "quality", "mode", "input_sha256", "frame", "version", "lib")}; R["products"] = {}
    ms = meshes(d, D)
    for pid, label in ((D["slab"], "slab"), (D["part"], "part")):
        L = ms.get(pid, [])
        if not L: R["products"][label] = dict(id=pid, tris=0, note="no geometry"); continue
        off = np.cumsum([0] + [len(v) for v, _ in L]); v = np.vstack([v for v, _ in L]); f = np.vstack([f + o for (_, f), o in zip(L, off)])
        r = dict(id=pid, meshes=len(L), tris=len(f), verts=len(v), bbox=[v.min(0).tolist(), v.max(0).tolist()], volume=float(tri_vol(v, f).sum()), area=float((np.linalg.norm(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), axis=1) / 2e6).sum()))
        for tol in (0.001, 0.02, 0.1): t = topo(v, f, tol); r[f"weld_{tol}"] = {k: x for k, x in t.items() if k != "shells"} | dict(shells=len(t["shells"]), positive=sum(s["vol"] > 0 for s in t["shells"]), negative=sum(s["vol"] < 0 for s in t["shells"]), shells_with_open=sum(s["unbalanced"] > 0 or s["open"] > 0 for s in t["shells"]), kinds=Counter(f"tris={s['tris']} vol={s['vol']:.4f} open={s['open']} unbal={s['unbalanced']}" for s in t["shells"]).most_common(12)); T = t if tol == 0.02 else (T if tol > .02 else None)
        r["shell_list"] = T["shells"]; o = openings(v, f, ops, D); r["states"] = Counter(x["state"] for x in o.values()); r["openings"] = o; r["field"] = field(v, f, D, ops)
        r["arc_segments"], r["volume_expected_arcseg"] = arcseg(v, sys.argv[1], D); R["products"][label] = r
    json.dump(R, open(sys.argv[4], "w"), default=lambda x: x.item() if hasattr(x, "item") else str(x))
    for l, p in R["products"].items(): print(sys.argv[2].split("/")[-1], l, json.dumps({k: x for k, x in p.items() if k not in ("openings", "shell_list")}, indent=1, default=str))
EOF_analyze.py
cat > "$W/py/ios_dump.py" <<'EOF_ios_dump.py'
"""ios_dump.py <ifc> <outdir> <tag> [key=value ...]  -- IfcOpenShell per product, own log per product"""
import sys, os, json
import ifcopenshell, ifcopenshell.geom
src, out, tag = sys.argv[1:4]
w = ifcopenshell.ifcopenshell_wrapper
w.set_log_format_json(); w.turn_on_detailed_logging()
s = ifcopenshell.geom.settings()
s.set("use-world-coords", False); s.set("weld-vertices", True)
lib = "opencascade"
for kv in sys.argv[4:]:
    k, v = kv.split("=", 1)
    if k == "lib": lib = v; continue
    s.set(k, {"true": True, "false": False}.get(v, float(v) if v.replace(".", "").isdigit() else v))
names = s.setting_names()
vals = {}
for n in names:
    try: vals[n] = repr(s.get(n))
    except Exception as e: vals[n] = "?" + str(e)[:60]
m = ifcopenshell.open(src)
res = {"version": ifcopenshell.version, "lib": lib, "settings": vals, "products": {}}
for t in ("IfcSlab", "IfcBuildingElementPart"):
    for p in m.by_type(t):
        log = f"{out}/ios-log-{tag}-{p.id()}.log"
        fd = os.open(log, os.O_CREAT | os.O_TRUNC | os.O_WRONLY); o1, o2 = os.dup(1), os.dup(2)
        os.dup2(fd, 1); os.dup2(fd, 2); rec = {"type": t}
        try:
            sh = ifcopenshell.geom.create_shape(s, p, geometry_library=lib)
            rec.update(verts=list(sh.geometry.verts), faces=list(sh.geometry.faces), matrix=list(sh.transformation.matrix))
        except Exception as e:
            rec["error"] = f"{type(e).__name__}: {e}"
        r = w.get_log()
        sys.stdout.flush(); 
        if r: os.write(1, r.encode())
        os.dup2(o1, 1); os.dup2(o2, 2); os.close(fd)
        res["products"][p.id()] = rec
        print(t, p.id(), rec.get("error"), len(rec.get("faces", [])) // 3, "log bytes", os.path.getsize(log))
json.dump(res, open(f"{out}/{tag}.json", "w"))
print(json.dumps(vals, indent=0))
EOF_ios_dump.py
cat > "$W/py/short.py" <<'EOF_short.py'
"""short.py <dir> <failed-steps-file> <label...> : RESULT lines, most important first, <= 4900 characters"""
import sys, os, json, zlib, base64, glob, re
from collections import Counter, defaultdict
KEEP = ("mesher-linear-deflection", "mesher-angular-deflection", "precision-factor", "boolean-attempt-2d", "disable-opening-subtractions", "weld-vertices", "use-world-coords", "convert-back-units", "circle-segments")
W, ff, labels = sys.argv[1], sys.argv[2], sys.argv[3:]; head, tab, fail, diff, pack, extra = [], [], [], [], [], []
fs = open(ff).read().split("\n") if os.path.exists(ff) else []; head.append("failed steps: " + ("; ".join(x for x in fs if x) or "none"))
def load(p):
    try: return json.load(open(p))
    except Exception: return None
order = [o["item"] for o in load(f"{W}/openings.json") or []]
for l in labels:
    a, raw = load(f"{W}/an-{l}.json"), load(f"{W}/{l}.json")
    if not a: tab.append(f"{l}: no result"); continue
    for nm, p in a["products"].items():
        if not p.get("tris"): tab.append(f"{l} {nm} #{p['id']}: no geometry"); continue
        t = p["weld_0.02"]; big = max(p["shell_list"], key=lambda s: s["tris"])
        tab.append(f"{l} {nm} #{p['id']}: V={p['volume']:.5f} A={p['area']:.4f} tris={p['tris']} meshes={p['meshes']} open={t['open_edges']} unbal={t['unbalanced_edges']} samedir={t['same_direction']} nonman={t['nonmanifold_edges']} shells={t['shells']} (vol>0:{t['positive']} <0:{t['negative']} open:{t['shells_with_open']}) open@1um={p['weld_0.001']['open_edges']} open@.1mm={p['weld_0.1']['open_edges']} hostshell V={big['vol']:.4f} tris={big['tris']} arcseg={p.get('arc_segments')} V_exp(arcseg)={p.get('volume_expected_arcseg')}")
        if "skip" in l: continue
        fld = p["field"]; diff.append(f"{l} {nm} states: {json.dumps(p['states'])}; field grid bad={fld['bad']} of {sum(fld['count'].values())} {fld['examples'][:2] if fld['bad'] else ''}")
        g = defaultdict(list); [g[o["state"]].append((k, o["opening"], o["z"])) for k, o in p["openings"].items()]
        for st, v in sorted(g.items(), key=lambda x: len(x[1])):
            if st in ("cavity", "empty") : continue
            diff.append(f"{l} {st}: {len(v)} solids in {len({x[1] for x in v})} openings e.g. " + ", ".join(f"#{k}(in #{o}) z={z[:8]}" for k, o, z in v[:3]))
        ks = [k for k, _ in t["kinds"][:6]]; extra.append(f"{l} shell kinds: " + " | ".join(f"{n}x {k}" for k, n in t["kinds"][:5]))
        S = [p["openings"][str(i)]["state"] for i in order]; names = sorted(set(S)); 
        if len(names) > 1 and len(names) <= 60: b64 = base64.b64encode(zlib.compress(bytes(names.index(x) for x in S), 9)).decode(); pack.append(f"{l} {nm} pack {json.dumps(names)} crc32={zlib.crc32(b64.encode()):08x} b64={b64}")
    if raw and "stats" in raw:
        d = raw["stats"].get("geometry_diagnostics") or {}; fail.append(f"{l} cuts failed={raw['stats']['total_csg_failures']} " + " ".join(f"{k}={json.dumps(d.get(k))}" for k in ("failuresByReason", "classification", "silentNoOps", "totalBudgetRefusals", "unsupportedItemsByType"))[:520])
    for q in glob.glob(f"{W}/ios-log-{l}-*.log"):
        c = Counter()
        for m in re.finditer(r'"level":"(\w+)","code":"(\w*)","message":"([^"]*)"', open(q, errors="replace").read()): c[(m[1], m[2], re.sub(r"-?\d[\d.e+-]*", "N", m[3])[:70])] += 1
        bad = {k: n for k, n in c.items() if k[0].lower() in ("error", "warning", "critical", "fatal")}; fail.append(f"{l} log {os.path.basename(q)}: warnings/errors {[(n, *k) for k, n in bad.items()][:8]} other {[(n, k[1], k[2]) for k, n in c.most_common(9) if k not in bad]}"[:700])
        fail += [f"{l} settings: " + " ".join(f"{k}={v}" for k, v in raw["settings"].items() if k in KEEP) + f" version={raw['version']} lib={raw['lib']}"] if raw and "settings" in raw and q.endswith("443658.log") else []
out, left = [], 0
for x in head + tab + fail + diff + pack + extra:
    x = "RESULT " + x
    if sum(len(y) + 1 for y in out) + len(x) > 4400: left += 1
    else: out.append(x)
out.append(f"RESULT left out for length: {left}"); open(f"{W}/short.txt", "w").write("\n".join(out)[:4990] + "\n")
open(f"{W}/full.txt", "w").write("\n".join(head + tab + fail + diff + pack + extra)); print("\n".join(out))
EOF_short.py
cat > "$W/py/slab14540_dump.rs" <<'EOF_slab14540_dump.rs'
//! Throwaway: dump meshes + diagnostics of one IFC at one quality.
//! Usage: slab14540_dump <in.ifc> <low|medium> <cut|skip> <out.json>
use ifc_lite_processing::{process, ProcessingRequest, TessellationQuality};
use serde_json::json;
use sha2::{Digest, Sha256};
fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let content = std::fs::read(&a[0]).unwrap();
    let sha: String = Sha256::digest(&content).iter().map(|b| format!("{b:02x}")).collect();
    let q = match a[1].as_str() { "low" => TessellationQuality::Low, "medium" => TessellationQuality::Medium, "highest" => TessellationQuality::Highest, _ => panic!() };
    let r = process(&content, &ProcessingRequest::full_pass().quality(q).skip_voids(a[2] == "skip"), &mut ());
    assert!(r.instances.is_empty());
    let meshes: Vec<_> = r.meshes.iter().map(|m| json!({
        "id": m.express_id, "type": m.ifc_type, "class": m.geometry_class, "item": m.geometry_item_id,
        "origin": m.origin, "local_to_world": m.local_to_world.map(|t| t.to_vec()),
        "positions": m.positions, "indices": m.indices,
    })).collect();
    let out = json!({
        "manifest_dir": env!("CARGO_MANIFEST_DIR"), "quality": a[1], "mode": a[2], "input_sha256": sha,
        "frame": format!("{:?}", r.frame), "metadata": r.metadata, "stats": r.stats, "meshes": meshes,
    });
    std::fs::write(&a[3], serde_json::to_vec(&out).unwrap()).unwrap();
    println!("ok {} meshes, manifest {}", r.meshes.len(), env!("CARGO_MANIFEST_DIR"));
}
EOF_slab14540_dump.rs
case $PART in A) V="A"; IOS=0;; BC) V="B C"; IOS=0;; IOS) V=""; IOS=1;; all) V="A B C"; IOS=1;; *) bad "unknown PART $PART"; exit 2;; esac
declare -A SHA=([A]=4ac5bb01bda6775d398ff47dfcc04359cc479e68 [B]=fcc63a1ac2f83696902e8521dccfd4630ad74d51 [C]=3de75429a51315aec808fb8695e2c356ddbb3514)
declare -A REF=([A]=main [B]=cloud/14540-fcc63a1a [C]=cloud/14136-3de75429)
say "PART=$PART cores=$(nproc) W=$W"
curl -sfL --retry 4 -o "$IFC" https://gist.githubusercontent.com/Blogbotana/0fd5ef698f0f5c54534d5ba371c5fa41/raw/6fd4b2285506b62642836d1622f35aa4b4d570dd/slab-part-openings.ifc
if echo "f902eb7de5d77933a8fecd01c52a1c289bf8fc42a2ac94f7bc7a18905f619231  $IFC" | sha256sum -c - >/dev/null 2>&1; then say "ifc sha256 ok"; else bad "ifc download or sha256"; exit 3; fi
venv(){ local p; p=$(command -v python3.12 || command -v python3); "$p" -m venv "$W/venv" || { pip install --user uv && python3 -m uv venv --seed "$W/venv"; } || return 1
  "$W/venv/bin/python" -m pip install -q numpy==2.0.2 shapely==2.0.7 scipy==1.14.1 mapbox-earcut==1.0.3 ifcopenshell==0.9.0.post1; }
venv > "$W/venv.log" 2>&1 && say "venv ok $("$W/venv/bin/python" -V)" || { bad "venv: $(tail -n1 "$W/venv.log" | cut -c1-200)"; exit 4; }
PY="$W/venv/bin/python -I"
$PY "$W/py/expected.py" "$IFC" > "$W/expected.txt" 2>&1 || bad expected
$PY "$W/py/openings.py" "$IFC" "$W/openings.json" > "$W/openings.txt" 2>&1 || bad openings
say "expected $(grep 'arcs/4096' "$W/expected.txt")"; LABELS=()
analyse(){ [ -s "$W/$1.json" ] || return 1; timeout 600 $PY "$W/py/analyze.py" "$IFC" "$W/$1.json" "$W/openings.json" "$W/an-$1.json" > "$W/an-$1.log" 2>&1 && say "analysed $1" || bad "analyse $1: $(tail -n1 "$W/an-$1.log" | cut -c1-200)"; }
version(){ # one ifc-lite version: checkout, build, run, analyse
  local v=$1 s=${SHA[$1]} d=$W/src-$1 t=$W/target-$1 q
  ( flock 9; git -C "$REPO" cat-file -e "$s^{commit}" 2>/dev/null || git -C "$REPO" fetch -q origin "${REF[$v]}" || git -C "$REPO" fetch -q origin "$s"
    git -C "$REPO" worktree add -f --detach "$d" "$s" ) 9>"$W/git.lock" > "$W/git-$v.log" 2>&1 || { bad "$v checkout: $(tail -n1 "$W/git-$v.log" | cut -c1-200)"; return; }
  [ "$(git -C "$d" rev-parse HEAD)" = "$s" ] && [ -z "$(git -C "$d" status --porcelain)" ] || { bad "$v not at clean $s"; return; }
  cp "$W/py/slab14540_dump.rs" "$d/rust/processing/examples/"
  # LTO off only to shorten the build; same optimisation level as a release build
  ( cd "$d" && CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 timeout "$(left)" cargo build --locked --release -p ifc-lite-processing --example slab14540_dump --target-dir "$t" ) > "$W/build-$v.log" 2>&1 || { bad "$v build: $(grep -m2 -E '^error' "$W/build-$v.log" | tr '\n' ' ' | cut -c1-300) $(tail -n1 "$W/build-$v.log" | cut -c1-200)"; return; }
  local b=$t/release/examples/slab14540_dump n; n=$(cat "$t"/release/deps/ifc_lite_geometry-*.d "$t"/release/deps/*ifc_lite_geometry-*.d 2>/dev/null | tr ' ' '\n' | grep -c -E 'prism_cut/(sealed|idle)\.rs$')
  say "$v built $s bin sha256 $(sha256sum "$b" | cut -c1-16) geometry from $(grep -oE 'Compiling ifc-lite-geometry [^)]*\)' "$W/build-$v.log" | head -1) sealed/idle sources seen: $n"
  export IFC_LITE_CACHE_DIR=$W/cache/$v; mkdir -p "$IFC_LITE_CACHE_DIR"
  for q in "low cut" "medium cut" "low skip"; do set -- $q; local l=$v-$1; [ $2 = skip ] && l=$v-$1-skip
    if timeout "$(left)" "$b" "$IFC" $1 $2 "$W/$l.json" > "$W/run-$l.log" 2>&1; then grep -q "manifest $d/rust/processing" "$W/run-$l.log" || bad "$l binary from another checkout"; say "ran $l"; analyse "$l"; else bad "$l run rc=$? $(tail -n1 "$W/run-$l.log" | cut -c1-200)"; fi
  done; }
ios(){ local tag=$1; shift; if timeout "$(left)" $PY "$W/py/ios_dump.py" "$IFC" "$W" "$tag" "$@" > "$W/run-$tag.log" 2>&1; then say "ran $tag"; analyse "$tag"; else bad "$tag run rc=$? (124 = time limit) $(tail -n1 "$W/run-$tag.log" | cut -c1-200)"; fi; }
if [ -n "$V" ]; then command -v cargo >/dev/null || { [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"; }; command -v cargo >/dev/null || { curl -sSfL https://sh.rustup.rs | sh -s -- -y --profile minimal > "$W/rustup.log" 2>&1; . "$HOME/.cargo/env"; }
  ( cd "$REPO" && rustup show active-toolchain || rustup toolchain install nightly-2025-11-15 --profile minimal ) > "$W/toolchain.log" 2>&1; fi
for v in $V; do version $v & LABELS+=("$v-low" "$v-medium" "$v-low-skip"); done
# second engine kernel only as a cross-check of the first; it may run out of time
if [ $IOS = 1 ]; then ios ios-occ & LABELS+=(ios-occ); [ $PART = IOS ] && { ios ios-cgal lib=cgal & LABELS+=(ios-cgal); ios ios-fine mesher-linear-deflection=0.0001 mesher-angular-deflection=0.05 & LABELS+=(ios-fine); }; fi
wait
$PY "$W/py/short.py" "$W" "$W/failed" "${LABELS[@]}" || bad "short table"
{ grep -h "built" "$W/progress" | sed 's/^/RESULT /' | cut -c1-330; cat "$W/short.txt"; } | head -c 4990 > "$W/s2" && mv "$W/s2" "$W/short.txt"
for v in $V; do git -C "$REPO" worktree remove --force "$W/src-$v" >/dev/null 2>&1; rm -rf "$W/target-$v"; done
cat "$W/short.txt"
