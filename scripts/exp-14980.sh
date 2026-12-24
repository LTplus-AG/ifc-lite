#!/usr/bin/env bash
# EXPERIMENT for #14980, never merged. Usage: scripts/exp-14980.sh <full sha>
# Builds once, runs the cases and the opening tests for three variants of the
# exit test (none = as on main, one, all) and prints a short table.
set -u
cd "$(dirname "$0")/.." || exit 2
[ "$(git rev-parse HEAD)" = "${1:?full sha}" ] || { echo "HEAD is $(git rev-parse HEAD), not $1"; exit 2; }
START=$SECONDS; LIMIT=${LIMIT:-5100}; JOBS=${JOBS:-4}
OUT=$PWD/target/exp-14980; mkdir -p "$OUT"
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0
left() { local s=$(( LIMIT - (SECONDS - START) )); echo $(( s > 1 ? s : 1 )); }
timeout 900 node scripts/fixtures/fetch-fixtures.mjs > "$OUT/fixtures.log" 2>&1; echo "fixtures exit $?"
cargo test -j "$JOBS" -p ifc-lite-processing --test pocket_depth_14980 --no-run --message-format=json > "$OUT/cases.json" 2> "$OUT/build1.log"
echo "build of the cases exit $? at $((SECONDS - START)) s"; grep -E "^(error|warning: unused)" -A7 "$OUT/build1.log" | head -40
timeout "$(left)" cargo test -j "$JOBS" -p ifc-lite-geometry -p ifc-lite-processing --no-run --no-fail-fast --message-format=json > "$OUT/all.json" 2> "$OUT/build2.log"
echo "build of all tests exit $? at $((SECONDS - START)) s"; grep -E "^error" -A7 "$OUT/build2.log" | head -20
python3 - "$OUT" <<'PY'
import json, sys
out = sys.argv[1]
def exes(name):
    found = {}
    for line in open(f"{out}/{name}.json"):
        try: m = json.loads(line)
        except ValueError: continue
        if m.get("executable") and m.get("profile", {}).get("test"):
            crate = "geometry" if "/rust/geometry/" in m["manifest_path"] else "processing"
            found[m["executable"]] = (m["target"]["name"], crate, m["manifest_path"].rsplit("/", 1)[0])
    return found
cases = [e for e, (n, _, _) in exes("cases").items() if n == "pocket_depth_14980"]
open(f"{out}/cases.exe", "w").write("\n".join(cases))
with open(f"{out}/suite.txt", "w") as f:
    for e, (n, c, d) in sorted(exes("all").items(), key=lambda kv: (kv[1][1], kv[1][0])):
        if n != "pocket_depth_14980" and "ratchet" not in n: f.write(f"{c}:{n}\t{e}\t{d}\n")
PY
CASES=$(cat "$OUT/cases.exe")
for v in none one all; do
  for t in 0 33 45; do FIX14980=$v TRACE14980=$t timeout 120 "$CASES" trace --exact --nocapture > "$OUT/trace.$v.$t" 2>&1; done
  pids=()
  for c in sweep shapes five; do FIX14980=$v timeout 900 "$CASES" $c --exact --nocapture > "$OUT/case.$v.$c" 2>&1 & done
  wait
done
for v in none one all; do
  for c in pairs twelve; do FIX14980=$v timeout 600 "$CASES" $c --exact --nocapture > "$OUT/case.$v.$c" 2>&1 & done
done; wait
echo "cases done at $((SECONDS - START)) s"
suite() { # variant, list
  local v=$1 list=$2
  export OUT v
  timeout "$(left)" xargs -a "$list" -P "$JOBS" -d '\n' -I{} bash -c '
    IFS=$(printf "\t") read -r name exe dir <<< "$1"
    cd "$dir" || exit
    log="$OUT/suite.$v.${name/:/.}"
    # Each binary is its own CARGO_MANIFEST_DIR, as under cargo.
    CARGO_MANIFEST_DIR=$dir FIX14980=$v timeout 900 "$exe" --test-threads=2 > "$log" 2>&1
    code=$?
    sed -nE "s/^test (.*) \.\.\. FAILED$/${name//\//.} \1/p" "$log" >> "$OUT/failed.$v"
    { [ $code -eq 0 ] || grep -q "^test result: FAILED" "$log"; } || echo "$name exit $code without a result" >> "$OUT/failed.$v"
    echo "$name" >> "$OUT/ran.$v"
  ' _ {}
  touch "$OUT/failed.$v" "$OUT/ran.$v"; sort -o "$OUT/failed.$v" "$OUT/failed.$v"
}
suite all "$OUT/suite.txt"; echo "suite all done at $((SECONDS - START)) s"
suite none "$OUT/suite.txt"; echo "suite none done at $((SECONDS - START)) s"
suite one "$OUT/suite.txt"; echo "suite one done at $((SECONDS - START)) s"
python3 - "$OUT" <<'PY' | tee "$OUT/summary.txt"
import glob, sys, re
out = sys.argv[1]; V = ["none", "one", "all"]
rows, order = {}, []
for v in V:
    for c in ["sweep", "shapes", "five", "twelve", "pairs"]:
        for line in open(f"{out}/case.{v}.{c}", errors="replace"):
            at = line.find("ROW|")
            if at < 0: continue
            _, what, e, got, fail, edges, wrong, ok = line[at:].rstrip("\n").split("|")
            if what not in rows: rows[what] = {"e": e}; order.append(what)
            rows[what][v] = (got, fail, edges, wrong, ok)
def cell(r, v):
    if v not in r: return "no row"
    got, fail, edges, wrong, ok = r[v]
    return "ok" if ok == "ok" else f"{got} f{fail} o{edges} w{wrong}"
for v in V:
    bad = [w[6:] for w in order if w.startswith("sweep") and rows[w].get(v, ["BAD"])[-1] != "ok"]
    n = sum(w.startswith("sweep") and v in rows[w] for w in order)
    print(f"sweep {v}: {n} rows, wrong at {' '.join(bad) or '-'}")
print("CASE | expected | none | one | all   (f failures, o open edges, w wrong floors)")
fine = 0
for w in order:
    if w.startswith("sweep"): continue
    cells = [cell(rows[w], v) for v in V]
    if cells == ["ok"] * 3: fine += 1; continue
    print(f"{w} | {rows[w]['e']} | " + " | ".join(cells))
print(f"{fine} further rows right in all three")
F = {v: set(open(f"{out}/failed.{v}").read().splitlines()) for v in V}
for v in V: print(f"suite {v}: {len(open(f'{out}/ran.{v}').read().splitlines())} of {len(open(f'{out}/suite.txt').read().splitlines())} binaries, {len(F[v])} failed")
for v in ["one", "all"]:
    print(f"new with {v}: " + ("; ".join(sorted(F[v] - F["none"])) or "-"))
    print(f"gone with {v}: " + ("; ".join(sorted(F["none"] - F[v])) or "-"))
print("TRACE at 33 degrees, lower caps, in cut order")
for v in V:
    seen = []
    for line in open(f"{out}/trace.{v}.33", errors="replace"):
        if "TRACE" in line and "dir -1" in line:
            t = line[line.index("TRACE") + 6:].strip()
            if t not in seen: seen.append(t)
    print(f"[{v}]"); [print(" ", t[:260]) for t in seen[:4]]
PY
echo "total $((SECONDS - START)) s"
