#!/bin/bash
# ifc-lite: results of #14164 against #14540 (volumes, triangles, open edges, failed cuts). No timings.
# Start in a checkout of LTplus-AG/ifc-lite: PART=tests|small|synth|big bash cmp14164-cloud.sh
# Writes only to W (default: cmp14164-PART next to the checkout): progress, done, short.txt (at most 5000 characters). Pushes nothing.
# Finished builds and runs in W are kept. SHOW=X|Y|YX|base|XvsY|tiny|beams|hosts|tests|norun|head FROM=n puts other lines into short.txt.
set -uo pipefail
_W=${W:-$(dirname "$(git rev-parse --show-toplevel)")/cmp14164-${PART:-none}}; mkdir -p "$_W/s"
cat > "$_W/s/cmp_probe.rs" <<'CMPEOF'
// Throwaway comparison probe: one JSON line per mesh. RESULTS only.
use ifc_lite_processing::{process_geometry, MeshData};
use std::collections::HashMap;
use std::io::Write;

fn p(m: &MeshData, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [0, 1, 2].map(|k| f64::from(m.positions[b + k]))
}
fn volume(m: &MeshData) -> f64 {
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for &i in &m.indices { let q = p(m, i); for k in 0..3 { lo[k] = lo[k].min(q[k]); hi[k] = hi[k].max(q[k]); } }
    let c = [0, 1, 2].map(|k| (lo[k] + hi[k]) / 2.0);
    let r = |i: u32| { let q = p(m, i); [q[0] - c[0], q[1] - c[1], q[2] - c[2]] };
    m.indices.chunks_exact(3).map(|t| {
        let [a, b, c] = [r(t[0]), r(t[1]), r(t[2])];
        a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    }).sum::<f64>() / 6.0
}
fn open(m: &MeshData, weld: f64) -> i64 {
    let key = |i: u32| p(m, i).map(|v| if weld == 0.0 { (v as f32 + 0.0).to_bits() as i64 } else { (v / weld).round() as i64 });
    let mut e: HashMap<([i64; 3], [i64; 3]), i64> = HashMap::new();
    for t in m.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(key);
        for (x, y) in [(a, b), (b, c), (c, a)] {
            if x == y { continue; }
            *e.entry((x.min(y), x.max(y))).or_insert(0) += if x < y { 1 } else { -1 };
        }
    }
    e.values().map(|n| n.abs()).sum()
}
fn hash(m: &MeshData) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    let mut f = |v: u64| { h ^= v; h = h.wrapping_mul(0x100000001b3); };
    m.positions.iter().for_each(|v| f(v.to_bits() as u64));
    f(1); m.indices.iter().for_each(|v| f(*v as u64));
    f(2); m.origin.iter().for_each(|v| f(v.to_bits()));
    h
}
fn main() {
    let path = std::env::args().nth(1).expect("model");
    let out = std::env::args().nth(2).expect("out");
    let bytes = std::fs::read(&path).expect("read");
    let r = process_geometry(&bytes);
    let mut w = std::io::BufWriter::new(std::fs::File::create(out).unwrap());
    for m in &r.meshes {
        writeln!(w, "{}", serde_json::json!({"id": m.express_id, "type": m.ifc_type, "tris": m.indices.len() / 3,
            "vol": volume(m), "open": open(m, 1e-5), "open0": open(m, 0.0), "hash": format!("{:016x}", hash(m))})).unwrap();
    }
    writeln!(w, "{}", serde_json::json!({"end": true, "meshes": r.meshes.len()})).unwrap();
}
CMPEOF
cat > "$_W/s/patch_fail.py" <<'CMPEOF'
import sys
f=sys.argv[1]+"/rust/processing/src/processor/csg_failures.rs"
s=open(f).read()
a="items: &[ItemFailures]) {\n"
assert s.count(a)==1
s=s.replace(a,a+'''        if std::env::var_os("CMP_FAIL").is_some() {
            let mut one = ItemFailureCounts::default();
            one.add(id, items);
            for (reason, n) in one.reasons() { eprintln!("CMPFAIL {id} item {reason} {n}"); }
            for (pid, fails) in &records {
                let mut by: HashMap<&'static str, usize> = HashMap::new();
                for f in fails { *by.entry(f.reason.label()).or_insert(0) += 1; }
                for (reason, n) in by { eprintln!("CMPFAIL {id} {pid} {reason} {n}"); }
            }
        }
''')
open(f,"w").write(s)
CMPEOF
cat > "$_W/s/gen.py" <<'CMPEOF'
# Synthetic hosts with openings. usage: gen.py OUTDIR ; prints true volumes to OUTDIR/truth.json
import json, math, os, sys
out = sys.argv[1]; os.makedirs(out, exist_ok=True); truth = {}
def ring(cx, cy, r, n, a0=0.0): return [(cx + r*math.cos(a0+2*math.pi*k/n), cy + r*math.sin(a0+2*math.pi*k/n)) for k in range(n)]
def rect(x0, y0, x1, y1): return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
def spans(polys, y):
    s = []
    for p in polys:
        xs = []
        for (x0, y0), (x1, y1) in zip(p, p[1:]+p[:1]):
            if (y0 <= y) != (y1 <= y): xs.append(x0+(y-y0)*(x1-x0)/(y1-y0))
        xs.sort(); s += list(zip(xs[::2], xs[1::2]))
    s.sort(); m = []
    for a, b in s:
        if m and a <= m[-1][1]: m[-1][1] = max(m[-1][1], b)
        else: m.append([a, b])
    return m
def removed_area(host, polys, n=3001):
    B = [(min(q[1] for q in p), max(q[1] for q in p), p) for p in polys]
    ys = [p[1] for p in host]; lo, hi = min(ys), max(ys); h = (hi-lo)/n; t = 0.0
    for i in range(n):
        y = lo+(i+0.5)*h; H = spans([host], y)
        for a, b in spans([p for l, u, p in B if l <= y <= u], y):
            for c, d in H: t += max(0.0, min(b, d)-max(a, c))
    return t*h
def area(p): return abs(sum(a[0]*b[1]-b[0]*a[1] for a, b in zip(p, p[1:]+p[:1])))/2
def write(name, host, T, ops, rot=0.0, off=(0.0, 0.0, 0.0), cls="IFCSLAB", up=True):
    """ops: list of (polygon, z0, z1) in host coordinates, extruded along the host's own axis"""
    L = []
    def add(s): L.append(s); return "#%d" % len(L)
    def pt(*c): return add("IFCCARTESIANPOINT((%s))" % ",".join("%.9f" % v for v in c))
    def prof(p):
        ids = [pt(*q) for q in p]
        return add("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,%s)" % add("IFCPOLYLINE((%s))" % ",".join(ids+ids[:1])))
    z = add("IFCDIRECTION((0.,0.,1.))"); o = pt(0, 0, 0); ax = add("IFCAXIS2PLACEMENT3D(%s,$,$)" % o)
    ctx = add("IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,%s,$)" % ax)
    u = add("IFCUNITASSIGNMENT((%s,%s))" % (add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"), add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")))
    g = [0]
    def guid(): g[0] += 1; return "%022d" % g[0]
    add("IFCPROJECT('%s',$,'cmp',$,$,$,$,(%s),%s)" % (guid(), ctx, u))
    def solid(p, z0, z1):
        pl = add("IFCAXIS2PLACEMENT3D(%s,$,$)" % pt(0, 0, z0))
        s = add("IFCEXTRUDEDAREASOLID(%s,%s,%s,%.9f)" % (prof(p), pl, z, z1-z0))
        return add("IFCPRODUCTDEFINITIONSHAPE($,$,(%s))" % add("IFCSHAPEREPRESENTATION(%s,'Body','SweptSolid',(%s))" % (ctx, s)))
    d = add("IFCDIRECTION((%.12f,%.12f,0.))" % (math.cos(rot), math.sin(rot)))
    if up: base = add("IFCAXIS2PLACEMENT3D(%s,%s,%s)" % (pt(*off), z, d))
    else:  base = add("IFCAXIS2PLACEMENT3D(%s,%s,%s)" % (pt(*off), d, add("IFCDIRECTION((0.,0.,1.))")))
    lp = add("IFCLOCALPLACEMENT($,%s)" % base)
    tail = "$" if cls == "IFCBEAM" else ".NOTDEFINED."
    h = add("%s('%s',$,'host',$,$,%s,%s,$,%s)" % (cls, guid(), lp, solid(host, 0, T), tail))
    for p, z0, z1 in ops:
        l2 = add("IFCLOCALPLACEMENT(%s,%s)" % (lp, ax))
        op = add("IFCOPENINGELEMENT('%s',$,'o',$,$,%s,%s,$,.OPENING.)" % (guid(), l2, solid(p, z0, z1)))
        add("IFCRELVOIDSELEMENT('%s',$,$,$,%s,%s)" % (guid(), h, op))
    with open(f"{out}/{name}.ifc", "w") as f:
        f.write("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('c','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n")
        f.writelines("#%d=%s;\n" % (i+1, s) for i, s in enumerate(L)); f.write("ENDSEC;\nEND-ISO-10303-21;\n")
    cuts = sorted({0.0, T, *(min(max(v, 0.0), T) for _, a, b in ops for v in (a, b))}); vol = area(host)*T
    cache = {}
    for a, b in zip(cuts, cuts[1:]):
        k = tuple(i for i, (_, z0, z1) in enumerate(ops) if z0 <= (a+b)/2 <= z1)
        if k not in cache: cache[k] = removed_area(host, [ops[i][0] for i in k]) if k else 0.0
        vol -= cache[k]*(b-a)
    truth[name] = {"vol": vol, "openings": len(ops)}
T = 0.25
def grid(n, cols, pitch, r, sides, two, m=0.3):
    rows = -(-n//cols); P = [(m+r+(i % cols)*pitch, m+r+(i//cols)*pitch) for i in range(n)]
    host = rect(0, 0, 2*m+2*r+(min(cols, n)-1)*pitch, 2*m+2*r+(rows-1)*pitch)
    return host, [(ring(x, y, r, sides, 0.1), T*0.4 if two and i % 2 else -0.05, T+0.05) for i, (x, y) in enumerate(P)]
def rows(n, cols, pitch, r, sides, two):   # overlap only along a row
    P = [(0.3+r+(i % cols)*pitch, 0.3+r+(i//cols)*(2*r+0.1)) for i in range(n)]
    host = rect(0, 0, 0.6+2*r+(min(cols, n)-1)*pitch, 0.6+2*r+(-(-n//cols)-1)*(2*r+0.1))
    return host, [(ring(x, y, r, sides, 0.1), T*0.4 if two and i % 2 else -0.05, T+0.05) for i, (x, y) in enumerate(P)]
for n in (12, 40, 90, 146):
    h, o = rows(n, n, 0.15, 0.1, 12, True); write(f"chain2d-{n}", h, T, o)          # one cluster, two depths
    h, o = rows(n, n, 0.15, 0.1, 12, False); write(f"chain1d-{n}", h, T, o)         # one cluster, one depth
for n in (40, 90): h, o = rows(n, 20, 0.15, 0.1, 12, True); write(f"rows2d-{n}", h, T, o); write(f"rows2d-rot-{n}", h, T, o, rot=0.7, off=(300., -200., 5.))
for n in (36, 64, 100): h, o = grid(n, 10, 0.12, 0.1, 12, True); write(f"dense2d-{n}", h, T, o)
for n, c in ((96, 96), (147, 20), (261, 261)): h, o = grid(n, c, 0.1005, 0.05, 8, True, 0.05); write(f"near2d-{n}x{c}", h, T, o)
# formers: enclosed and apart (the case of #14540); enclosed but overlapping (not that case)
def formers(n, cols, pitch, shafts, rot, name):
    P = [(0.4+(i % cols)*pitch, 0.4+(i//cols)*pitch) for i in range(n)]; w = 0.8+(cols-1)*pitch; hh = 0.8+(-(-n//cols)-1)*pitch
    o = [(ring(x, y, 0.08, 12, 0.1), 0.05, 0.2) for x, y in P] + [(ring(0.4+i*0.15, hh+0.3, 0.1, 12, 0.1), -0.05, T+0.05) for i in range(shafts)]
    write(name, rect(0, 0, w, hh+0.7), T, o, rot=rot, off=(12., 7., 3.) if rot else (0., 0., 0.))
formers(400, 25, 0.2, 0, 0.0, "formers-400"); formers(400, 25, 0.2, 10, 0.0, "formers-400-shafts10"); formers(400, 25, 0.2, 10, 0.7, "formers-400-shafts10-rot")
formers(90, 15, 0.12, 0, 0.0, "formers-touching-90"); formers(90, 15, 0.12, 8, 0.7, "formers-touching-90-shafts8-rot")
# a part that its own openings remove completely (reporter: 62 tiny meshes / 18 parts without a mesh)
P = ring(3, 3, 1.5, 40, 0.03); big = [(rect(0, 0, 6, 6), -0.05, T+0.05)]
write("gone-one-larger", P, T, big); write("gone-same-outline", P, T, [(P, 0.0, T)]); write("gone-same-outline-through", P, T, [(P, -0.05, T+0.05)])
tiles = lambda n, ov: [(rect(1.4+3.2*i/n-ov, 1.4+3.2*j/n-ov, 1.4+3.2*(i+1)/n+ov, 1.4+3.2*(j+1)/n+ov), -0.05, T+0.05) for i in range(n) for j in range(n)]
for ov, t in ((0.0, "abut"), (0.02, "overlap")):
    for rot, r in ((0.0, ""), (0.7, "-rot")): write(f"gone-tiles8-{t}{r}", P, T, tiles(8, ov), rot=rot, off=(4000., -2500., 40.) if rot else (0., 0., 0.))
discs = [(ring(1.4+3.2*(i+.5)/9, 1.4+3.2*(j+.5)/9, 0.3, 12, 0.1), -0.05 if (i+j) % 2 else 0.0, T+0.05 if (i+j) % 2 else T) for i in range(9) for j in range(9)]
write("gone-discs81", P, T, discs); write("gone-discs81-rot", P, T, discs, rot=0.7, off=(4000., -2500., 40.))
write("gone-same-outline-discs81", P, T, [(P, 0.0, T)]+discs)
# beams: I-section extruded along the member; openings through the web are extruded along the web normal in a plate host
web = rect(0, 0, 8, 0.5)
write("beam-web-24-overlap", web, 0.02, [(ring(0.5+0.25*i, 0.25, 0.15, 24), -0.05, 0.07) for i in range(24)], cls="IFCBEAM", up=False, rot=0.4)
write("beam-web-24-apart", web, 0.02, [(ring(0.5+0.3*i, 0.25, 0.12, 24), -0.05, 0.07) for i in range(24)], cls="IFCBEAM", up=False, rot=0.4)
write("beam-pockets-24", rect(0, 0, 8, 0.4), 0.4, [(ring(0.5+0.25*i, 0.2, 0.15, 24), 0.25, 0.45) for i in range(24)], cls="IFCBEAM", up=False, rot=0.4)
json.dump(truth, open(f"{out}/truth.json", "w"), indent=1); print(len(truth), "files")
CMPEOF
cat > "$_W/s/site_variant.py" <<'CMPEOF'
import sys
s = open(sys.argv[1]).read(); k = "\nENDSEC;\nEND-ISO"; assert s.count(k) == 1 and "#140=IFCLOCALPLACEMENT($" in s
open(sys.argv[2], "w").write(s.replace(k, "\n#1915600=IFCSITE('0000000000000000000099',#18,'Site',$,$,#140,$,$,.ELEMENT.,$,$,$,$,$);" + k))
CMPEOF
cat > "$_W/s/compare.py" <<'CMPEOF'
# usage: compare.py W PART [SHOW] [FROM]   reads W/out, W/log, W/head.txt; writes W/short.txt (<= 5000 bytes)
import collections, json, os, re, sys
W, PART = sys.argv[1], sys.argv[2]; SHOW = sys.argv[3] if len(sys.argv) > 3 else ""; FROM = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] else 0
LIM = 4950; out = f"{W}/out"
V = ["v410", "baseX", "X", "baseY", "Y", "YX"]
N = {"v410": "410", "baseX": "bX", "X": "X", "baseY": "main", "Y": "Y", "YX": "Y+X"}
PAIRS = {"X": ("baseX", "X"), "Y": ("baseY", "Y"), "YX": ("Y", "YX"), "base": ("baseX", "baseY"), "XvsY": ("X", "Y")}
CODE = {"OperandTooLarge": "O", "KernelError": "K"}
def lines(p):
    try: return open(p, errors="replace").read().splitlines()
    except OSError: return []
try: truth = json.load(open(f"{W}/s/synth/truth.json"))
except (OSError, ValueError): truth = {}
new = lambda t: dict(type=t, n=0, tris=0, vol=0.0, open=0, h=[], fail={})
E = new("-")
def load(v, m):
    st = (lines(f"{out}/{v}/{m}.exit") or ["missing"])[0].strip()
    if st != "0": return None, st
    d = {}; end = False
    for l in lines(f"{out}/{v}/{m}.jsonl"):
        try: r = json.loads(l)
        except ValueError: return None, "truncated"
        if r.get("end"): end = True; continue
        e = d.setdefault(r["id"], new(r["type"]))
        e["n"] += 1; e["tris"] += r["tris"]; e["vol"] += abs(r["vol"]); e["open"] += r["open"]; e["h"].append(r["hash"])
    if not end: return None, "truncated"
    for l in lines(f"{out}/{v}/{m}.err"):
        if l.startswith("CMPFAIL ") and len(l.split()) == 5:
            _, i, _, reason, n = l.split(); e = d.setdefault(int(i), new("?")); e["fail"][reason] = e["fail"].get(reason, 0)+int(n)
    return d, "0"
F = lambda f: "+".join(f"{CODE.get(k, k)}{f[k]}" for k in sorted(f)) or "0"
def tot(d):
    f = collections.Counter()
    for e in d.values(): f.update(e["fail"])
    return sum(e["tris"] for e in d.values()), sum(e["vol"] for e in d.values()), sum(e["open"] for e in d.values()), dict(f), sum(e["n"] for e in d.values())
sh = lambda m: re.sub(r"^(ara3d|buildingsmart|various|issues|ifcopenshell|structural|repo_)_+", "", m).replace("rust_geometry_tests_fixtures_", "g:").replace("rust_processing_tests_fixtures_", "p:")[:26]
models = sorted({f[:-5] for v in V if os.path.isdir(f"{out}/{v}") for f in os.listdir(f"{out}/{v}") if f.endswith(".exit")})
asked = [l.split("\t")[0] for l in lines(f"{W}/s/run.txt")]; models += [m for m in asked if m not in models]
S = {k: collections.Counter() for k in PAIRS}; P = {k: [] for k in PAIRS}; norun = []; hosts = []
TINY = {v: [] for v in V[1:]}; BEAM = {v: [] for v in V[1:]}; TYP = {v: collections.defaultdict(lambda: [0, 0]) for v in V[1:]}; cmp410 = collections.Counter()
ty = lambda x, y: y["type"] if y["type"] not in ("-", "?") else x["type"]
for m in models:
    D = {v: load(v, m) for v in V}; bad = [f"{N[v]}={s}" for v, (d, s) in D.items() if d is None]
    if bad: norun.append(f"NORUN {sh(m)} {' '.join(bad)}")
    own = m.startswith(("synth__", "gist", "xfixture"))
    if own:
        g = collections.OrderedDict()
        for v in V:
            d = D[v][0]
            if d is None or v == "v410" and not re.search("gist|gone|beam", m): continue
            t = tot({i: e for i, e in d.items() if e["type"] != "IfcOpeningElement"}); f = "?" if v == "v410" else F(t[3])
            g.setdefault(f"{t[1]:.4f}/{t[0]}/{t[2]}/{f}" if t[4] or t[3] else f"none/{f}", []).append(N[v])
        t = truth.get(m[7:], {}).get("vol"); T = f" T={max(t, 0):.4f}" if t is not None else ""
        hosts.append(m.replace("synth__", "")+T+" | "+" | ".join("=".join(v)+" "+k for k, v in g.items()))
    for k, (a, b) in PAIRS.items():
        A, B = D[a][0], D[b][0]
        if A is None or B is None: continue
        s = S[k]; s["models"] += 1; ids = set(A) | set(B); s["products"] += len(ids); any_ = False
        ta, tb = tot(A), tot(B); s["trisA"] += ta[0]; s["trisB"] += tb[0]; s["openA"] += ta[2]; s["openB"] += tb[2]; s["failA"] += sum(ta[3].values()); s["failB"] += sum(tb[3].values())
        for i in ids:
            x, y = A.get(i, E), B.get(i, E)
            if x["h"] == y["h"] and x["fail"] == y["fail"]: continue
            any_ = True; s["changed"] += 1; dv = abs(x["vol"]-y["vol"]); real = dv > 1e-6 or x["open"] != y["open"] or x["fail"] != y["fail"]; s["real"] += real
            P[k].append((not real, -dv, -abs(x["open"]-y["open"]), -abs(x["tris"]-y["tris"]), f"{sh(m)} #{i} {ty(x, y)[3:]} v{x['vol']:.6f}>{y['vol']:.6f} t{x['tris']}>{y['tris']} o{x['open']}>{y['open']} f{F(x['fail'])}>{F(y['fail'])}"))
        s["same"] += not any_
    if own or D["v410"][0] is None: continue
    for v in V[1:]:
        O, X = D["v410"][0], D[v][0]
        if X is None: continue
        cmp410[v] += 1
        for i in set(O) | set(X):
            x, y = O.get(i, E), X.get(i, E); t = ty(x, y); TYP[v][t][0] += x["tris"]; TYP[v][t][1] += y["tris"]
            if x["tris"] == 0 and 0 < y["tris"] <= 40: TINY[v].append(f"{sh(m)} #{i} {t[3:]} t{y['tris']} v{y['vol']:.2e}")
            if t == "IfcBeam" and x["tris"] != y["tris"]: BEAM[v].append((-abs(y["tris"]-x["tris"]), y["tris"]-x["tris"], f"{sh(m)} #{i} v{x['vol']:.6f}>{y['vol']:.6f} t{x['tris']}>{y['tris']} o{x['open']}>{y['open']} f{F(y['fail'])}"))
for k in P: P[k].sort()
head = [l[7:] for l in lines(f"{W}/head.txt") if l.startswith("RESULT ")]
bad = [l for l in head if "FAIL" in l]; info = [l for l in head if "FAIL" not in l and l.startswith(("CHECKOUT", "GIST", "FIXTURES", "ENV", "YX"))]
# tests
tests = []; red = []
for n in ("XT", "YT", "baseYT"):
    for kind in ("unit", "integ"):
        L = lines(f"{W}/log/{kind}-{n}.log")
        if not L: continue
        ok = [l[5:-7] for l in L if re.match(r"test .* \.\.\. ok$", l)]; no = [l[5:-11] for l in L if re.match(r"test .* \.\.\. FAILED$", l)]
        err = [l for l in L if re.match(r"error(\[|:)", l)]; ex = (lines(f"{W}/log/{kind}-{n}.exit") or ["?"])[0]
        tests.append(f"TEST {n} {kind} exit={ex} passed={len(ok)} failed={len(no)}"+(f" compile_errors={err[:2]}" if err and not ok and not no else ""))
        new_ = [t.split("::")[-1] for t in ok if re.search(r"issue_14136|skipping_contours|a_refund|nested_elements_and|the_element_peak", t)]
        tests.append(f"  green new: {', '.join(new_) or '-'}"); tests += [f"  RED {t.split('::')[-1]}" for t in no]
        for i, l in enumerate(L):
            if "panicked at" in l: red.append(f"PANIC {n} {re.sub(r'^.*panicked at ', '', l)[-60:]} {' '.join(L[i+1:i+4])[:230]}")
rf = lines(f"{W}/log/refund-YT.log")
if rf: tests.append("REFUND tests on Y, compile exit="+(lines(f"{W}/log/refund-YT.exit") or ["?"])[0]+" "+"; ".join(f"{c}x {e[:110]}" for e, c in collections.Counter(l for l in rf if re.match(r"error(\[|:)", l)).most_common(4)))
full = {k: [r[4] for r in P[k]] for k in P}; full.update(tiny=[f"{N[v]} {t}" for v in TINY for t in TINY[v]], beams=[f"{N[v]} {b[2]}" for v in BEAM for b in sorted(BEAM[v])], hosts=hosts, norun=norun, tests=tests+red, head=head)
def emit(L, foot):
    o = []; n = 0
    for l in L:
        l = l[:900]; b = len(l.encode())+1
        if n+b > LIM-150: break
        o.append(l); n += b
    left = len(L)-len(o); o.append(foot(len(o), left)); open(f"{W}/short.txt", "w").write("\n".join(o)[:LIM+40]+"\n")
if SHOW:
    L = full.get(SHOW, [f"unknown SHOW; use one of {sorted(full)}"])[FROM:]
    emit(L, lambda n, left: f"-- SHOW={SHOW} FROM={FROM}: {n} lines, {left} left; next FROM={FROM+n}")
else:
    L = [f"PART={PART} complete={os.path.exists(W+'/complete')}"]+[f"! {b[:200]}" for b in bad[:12]]+[n[:160] for n in norun[:10]]
    if len(norun) > 10: L.append(f"NORUN ... {len(norun)-10} more (SHOW=norun)")
    if PART == "tests": L += tests+red+[i[:110] for i in info]
    else:
        for k, s in S.items():
            if s["models"] and PART != "synth": L.append(f"PAIR {k} {N[PAIRS[k][0]]}>{N[PAIRS[k][1]]}: models={s['models']} same={s['same']} products={s['products']} changed={s['changed']} with_v/o/f_change={s['real']} tris={s['trisA']}>{s['trisB']} open={s['openA']}>{s['openB']} fail={s['failA']}>{s['failB']}")
        if PART == "synth": L.append("HOSTS name T=true | versions vol/tris/open/fails (O=OperandTooLarge K=KernelError)"); L += hosts
        else:
            for v in ("baseX", "X", "baseY", "Y"):
                b = TYP[v]["IfcBeam"]; e = TYP[v]["IfcBuildingElementPart"]
                L.append(f"410>{N[v]} models={cmp410[v]} TINY={len(TINY[v])} {collections.Counter(t.split(' ')[2] for t in TINY[v]).most_common(3)} BEAMS tris={b[0]}>{b[1]} changed={len(BEAM[v])} grew={sum(x[1] > 0 for x in BEAM[v])} PARTS tris={e[0]}>{e[1]}")
            for k in ("X", "Y", "YX"):
                R = [r[4] for r in P[k] if not r[0]]; L.append(f"CHANGED {k}: {len(R)} with volume, open edges or failures; showing {min(15, len(R))}, {max(0, len(R)-15)} left out"); L += R[:15]
            for v in ("X", "Y"): L += [f"BEAM 410>{N[v]} {b[2]}" for b in sorted(BEAM[v])[:4]]+[f"TINY {N[v]} {t}" for t in TINY[v][:4]]
        L += [i[:110] for i in info]
    emit(L, lambda n, left: f"-- {left} lines left out; more: SHOW={'|'.join(k for k in full if full[k])} FROM=n")
CMPEOF
REPO=$(git rev-parse --show-toplevel); export W=$_W; PART=${PART:?set PART=tests, small, synth or big}
mkdir -p "$W"/{s,co,bin,out,log,gist,tgt}; rm -f "$W/done" "$W/complete" "$W/short.txt"; : > "$W/progress"; : > "$W/head.txt"
START=$(date +%s); BUDGET=${BUDGET:-70}   # minutes; no new model run starts after it, so the tables are always written
export END=$((START+BUDGET*60))
lim() { l=$((END-$(date +%s))); [ "$l" -lt 5 ] && l=5; [ "$l" -gt "$1" ] && l=$1; echo "$l"; }   # a time limit that also keeps the budget
step() { echo "$(( ($(date +%s)-START)/60 ))min $*" | tee -a "$W/progress"; }
say() { echo "RESULT $*" | tee -a "$W/head.txt"; }
finish() { rc=$?; cd "$W"; python3 -I "$W/s/compare.py" "$W" "$PART" "${SHOW:-}" "${FROM:-0}" > "$W/log/compare.log" 2>&1 || { echo "compare.py failed"; tail -5 "$W/log/compare.log"; tail -c 3000 "$W/head.txt"; } > "$W/short.txt"
  step "end, exit $rc"; touch "$W/done"; cat "$W/short.txt"; }
trap finish EXIT; trap 'exit 143' TERM INT
CORES=$(nproc); [ "$CORES" -gt 8 ] && CORES=8; MEMG=$(awk '/MemTotal/{print int($2/1048576)}' /proc/meminfo)
say "ENV part=$PART cores=$(nproc) memGiB=$MEMG disk=$(df -h "$W" | awk 'NR==2{print $4}')"
BX=280a069714eee73ddf516ed859f0a19619f82012; X=aacdeaa0407aa764a04f3b8853cce4b2685837ca
BY=4ac5bb01bda6775d398ff47dfcc04359cc479e68; Y=fcc63a1ac2f83696902e8521dccfd4630ad74d51
O=1c85b9e8cc490d3c7b6294f84957045349cce286   # 4.1.0, the reporter's reference
cd "$REPO"; step "fetch"
DEPTH=; [ "$(git rev-parse --is-shallow-repository)" = true ] && DEPTH=--depth=1
for c in $BX $X $BY $Y $O; do git cat-file -e "$c^{tree}" 2>/dev/null || git fetch -q $DEPTH origin "$c" || say "FAIL fetch $c"; done
co() { [ -d "$W/co/$1" ] || git worktree add -q --detach "$W/co/$1" "$2" || say "FAIL checkout $1"; say "CHECKOUT $1 $(git -C "$W/co/$1" rev-parse HEAD)"; }
export RUSTUP_MAX_RETRIES=5 CARGO_NET_RETRY=5

if [ "$PART" = tests ]; then
  co XT $X; co YT $Y; co baseYT $BY; T="$W/tgt/tests"
  for n in YT baseYT; do for f in rust/processing/tests/issue_14136_openings_side_by_side.rs rust/processing/tests/issue_14136_slab_parts_openings.rs rust/processing/tests/fixtures/issue_14136_slab_parts.ifc \
    rust/geometry/src/router/voids/coaxial_union_tests.rs rust/geometry/src/router/voids/coaxial_union_budget_tests.rs rust/geometry/src/router/voids/coaxial_union_snap_tests.rs; do git show $X:$f > "$W/co/$n/$f"; done; done
  for n in YT XT baseYT; do cd "$W/co/$n"; step "tests $n: unit"
    timeout "$(lim 1800)" cargo test -j "$CORES" --no-fail-fast -p ifc-lite-geometry --lib --target-dir "$T-$n" -- coaxial_union refund > "$W/log/unit-$n.log" 2>&1; echo $? > "$W/log/unit-$n.exit"
    if [ $n = YT ]; then step "tests YT: do the refund tests compile"   # they need code that only X has
      cp rust/geometry/src/kernel/budget.rs "$W/s/budget.bak"; git show $X:rust/geometry/src/kernel/budget/refund_tests.rs > rust/geometry/src/kernel/budget/refund_tests.rs
      printf '\n#[cfg(test)]\nmod refund { mod tests { include!("budget/refund_tests.rs"); } }\n' >> rust/geometry/src/kernel/budget.rs
      timeout "$(lim 900)" cargo test -j "$CORES" --no-run -p ifc-lite-geometry --lib --target-dir "$T-$n" > "$W/log/refund-YT.log" 2>&1; echo $? > "$W/log/refund-YT.exit"
      cp "$W/s/budget.bak" rust/geometry/src/kernel/budget.rs; rm rust/geometry/src/kernel/budget/refund_tests.rs; fi
    step "tests $n: integration"
    timeout "$(lim 1800)" cargo test -j "$CORES" --no-fail-fast -p ifc-lite-processing --test issue_14136_slab_parts_openings --test issue_14136_openings_side_by_side --target-dir "$T-$n" > "$W/log/integ-$n.log" 2>&1; echo $? > "$W/log/integ-$n.exit"
    rm -rf "$T-$n"; done
  touch "$W/complete"; exit 0
fi

# ---- models of this part, most important first
co v410 $O; co baseX $BX; co X $X; co baseY $BY; co Y $Y; co YX $Y
BIG='Holter|ISSUE_098|ISSUE_068|schependomlaan|advanced_model|Viadotto|S_Office|M3D-CON-CD'
cd "$W"; : > s/run.txt; name() { echo "${1%.*}" | sed 's|[/ ]|_|g'; }
case $PART in
synth) step "gist and synthetic files"
  G=https://gist.githubusercontent.com/Blogbotana/0fd5ef698f0f5c54534d5ba371c5fa41/raw/6fd4b2285506b62642836d1622f35aa4b4d570dd/slab-part-openings.ifc
  curl -fsSL --retry 5 -o gist/slab-part-openings.ifc "$G"; [ "$(sha256sum gist/slab-part-openings.ifc | cut -c1-64)" = f902eb7de5d77933a8fecd01c52a1c289bf8fc42a2ac94f7bc7a18905f619231 ] && say "GIST sha256 ok" || say "FAIL gist sha256"
  python3 -I s/site_variant.py gist/slab-part-openings.ifc s/gist-site.ifc; [ -f s/synth/truth.json ] || python3 -I s/gen.py s/synth
  printf 'gist\t%s\ngist-site\t%s\nxfixture__slab_parts\t%s\n' "$W/gist/slab-part-openings.ifc" "$W/s/gist-site.ifc" "$W/co/X/rust/processing/tests/fixtures/issue_14136_slab_parts.ifc" >> s/run.txt
  for f in s/synth/*.ifc; do printf 'synth__%s\t%s\n' "$(basename "$f" .ifc)" "$W/$f"; done >> s/run.txt ;;
small|big) step "fixtures"
  python3 -I - "$W/co/Y/tests/models/manifest.json" "$PART" "$BIG" > s/fixtures.txt <<'PY'
import json, re, sys
L = [f["path"] for f in json.load(open(sys.argv[1]))["files"] if f["path"].lower().endswith(".ifc") and f["size"] < 200e6 and bool(re.search(sys.argv[3], f["path"])) == (sys.argv[2] == "big")]
L.sort(key=lambda p: (not re.search("FZK|ISSUE_129|Holter|ISSUE_098|schependom|advanced", p), p)); print("\n".join(L))
PY
  mapfile -t FX < s/fixtures.txt; ( cd co/Y; node scripts/fixtures/fetch-fixtures.mjs "${FX[@]}" > "$W/log/fixtures.log" 2>&1 || say "FAIL some fixtures did not download"; say "FIXTURES $(node scripts/fixtures/fetch-fixtures.mjs --check "${FX[@]}" 2>&1 | tail -1)" )
  while read -r f; do printf '%s\t%s\n' "$(name "$f")" "$W/co/Y/tests/models/$f"; done < s/fixtures.txt >> s/run.txt
  [ "$PART" = small ] && ( cd co/Y; git ls-files 'rust/*/tests/fixtures/*.ifc' 'tests/fixtures/*.ifc' 'apps/viewer/public/samples/*.ifc' ) | while read -r f; do printf 'repo__%s\t%s\n' "$(name "$f")" "$W/co/Y/$f"; done >> s/run.txt ;;
*) say "FAIL unknown PART"; exit 2 ;;
esac
# ---- builds. No LTO: the arithmetic is the same, only the build is faster.
cd "$REPO"; git diff --binary $BX $X -- rust > "$W/s/x.patch"
[ -f "$W/co/YX/rust/geometry/src/kernel/budget/refund.rs" ] || { git -C "$W/co/YX" apply "$W/s/x.patch" && say "YX is Y plus the rust diff of X, no conflict" || say "FAIL YX patch does not apply"; }
for n in v410 baseX X baseY Y YX; do cp "$W/s/cmp_probe.rs" "$W/co/$n/rust/processing/examples/"; [ $n = v410 ] || grep -q CMP_FAIL "$W/co/$n/rust/processing/src/processor/csg_failures.rs" || python3 -I "$W/s/patch_fail.py" "$W/co/$n"; done
build() { cd "$W/co/$1" && timeout "$(lim 1800)" cargo build --release -j "$2" -p ifc-lite-processing --example cmp_probe --target-dir "$W/tgt/$1" --config profile.release.lto=false --config profile.release.codegen-units=16 > "$W/log/build-$1.log" 2>&1 \
  && cp "$W/tgt/$1/release/examples/cmp_probe" "$W/bin/$1" && step "built $1" || say "FAIL build $1: $(grep -E '^error' -A2 "$W/log/build-$1.log" | head -4 | tr '\n' ' ' | cut -c1-180)"; rm -rf "${W:?}/tgt/$1"; }
PAR=1; [ "$CORES" -ge 8 ] && [ "$MEMG" -ge 24 ] && PAR=2
(cd "$W/co/Y" && rustc --version)   # installs the pinned toolchain once
for n in Y baseY X baseX YX v410; do [ -x "$W/bin/$n" ] && continue; while [ "$(jobs -rp | wc -l)" -ge $PAR ]; do wait -n; done; build $n $((CORES/PAR)) & done; wait
# ---- runs, model by model, so a pair is never half done. Results only: runs may share the machine.
run1() { v=$1; m=$2; f=$3; mkdir -p "$W/out/$v"; [ "$(cat "$W/out/$v/$m.exit" 2>/dev/null)" = 0 ] && return 0
  left=$((END-$(date +%s))); [ "$left" -lt 5 ] && { echo out_of_time > "$W/out/$v/$m.exit"; return 0; }; [ "$left" -gt 1500 ] && left=1500
  CMP_FAIL=1 timeout "$left" "$W/bin/$v" "$f" "$W/out/$v/$m.jsonl" > /dev/null 2> "$W/out/$v/$m.err"; echo $? > "$W/out/$v/$m.exit"; }
export -f run1; NP=$CORES; TH=1; [ "$PART" = big ] && { NP=1; TH=$CORES; }
step "runs: $(wc -l < "$W/s/run.txt") models, $NP at a time"
while IFS=$'\t' read -r m f; do for v in v410 baseX X baseY Y YX; do [ -x "$W/bin/$v" ] && printf '%s\0%s\0%s\0' "$v" "$m" "$f"; done; done < "$W/s/run.txt" | RAYON_NUM_THREADS=$TH xargs -0 -r -n3 -P "$NP" bash -c 'run1 "$@"' _
step "runs done"; touch "$W/complete"
