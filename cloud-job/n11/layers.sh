#!/bin/bash
set -uo pipefail
H=$(cd "$(dirname "$0")" && pwd)
BASE=${1:-3d8214beb0e1a4e120f8a3a84999927208d9054a}
HEAD=${2:-54b06ecd07e5196d33e2dcf78f15e43402944d9c}

grep -q 'layer_slicing(true)' "$H/../meshes/train_table.rs" || { echo "RESULT STOP train_table missing layer_slicing(true)"; exit 2; }
bash "$H/../meshes/run.sh" 0 1 0 "base=$BASE" "new=$HEAD"
rc=$?

# 7 alternating timing rounds on dental_clinic.ifc and duplex.ifc using the built release binaries
TIMING=$(python3 - "$HOME/meshes/bin/base" "$HOME/meshes/bin/new" "$PWD/tests/models" <<'PY'
import sys, os, glob, subprocess, time, statistics
b_bin, n_bin, models_dir = sys.argv[1:4]
for target in ['dental_clinic.ifc', 'duplex.ifc']:
    matches = glob.glob(os.path.join(models_dir, '**', target), recursive=True)
    if not matches:
        print(f'RESULT TIMING {target} NOT_FOUND')
        continue
    mpath = matches[0]
    bt, nt = [], []
    # warmup
    subprocess.run([b_bin, 'table', mpath, '/tmp/t.tsv'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run([n_bin, 'table', mpath, '/tmp/t.tsv'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for r in range(7):
        order = [('b', b_bin, bt), ('n', n_bin, nt)] if r % 2 == 0 else [('n', n_bin, nt), ('b', b_bin, bt)]
        for _, exe, arr in order:
            t0 = time.perf_counter()
            subprocess.run([exe, 'table', mpath, '/tmp/t.tsv'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
            arr.append((time.perf_counter() - t0) * 1000.0)
    bm, nm = statistics.median(bt), statistics.median(nt)
    pct = (nm - bm) / bm * 100.0 if bm else 0.0
    print(f'RESULT TIMING {target} base={bm:.2f}ms[{min(bt):.2f}-{max(bt):.2f}] new={nm:.2f}ms[{min(nt):.2f}-{max(nt):.2f}] diff={pct:+.1f}%')
PY
)

echo "=== N11 LAYER COMPARISON SUMMARY ==="
echo "$TIMING"
if [ -f "$HOME/meshes/base-new.txt" ] && [ -f "$HOME/meshes/base-new.rows" ]; then
  python3 -I "$H/summarize_layers.py" "$HOME/meshes/base-new.txt" "$HOME/meshes/base-new.rows"
else
  echo "RESULT STOP missing compare outputs rc=$rc"
  exit 3
fi
[ ! -s "$HOME/meshes/failed" ] || { sed 's/^/RESULT FAILED_MODEL /' "$HOME/meshes/failed" | head -20; exit 4; }
exit "$rc"
