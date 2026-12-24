#!/bin/bash
set -uo pipefail
H=$(cd "$(dirname "$0")" && pwd)
BASE=${1:-3d8214beb0e1a4e120f8a3a84999927208d9054a}
HEAD=${2:-0cf07990adef69a044ca926e7f4dfbbaefd0ac6b}

grep -q 'layer_slicing(true)' "$H/../meshes/train_table.rs" || { echo "RESULT STOP train_table missing layer_slicing(true)"; exit 2; }
bash "$H/../meshes/run.sh" 0 1 0 "base=$BASE" "new=$HEAD"
rc=$?
echo "=== N11 LAYER COMPARISON SUMMARY ==="
if [ -f "$HOME/meshes/base-new.txt" ] && [ -f "$HOME/meshes/base-new.rows" ]; then
  python3 -I "$H/summarize_layers.py" "$HOME/meshes/base-new.txt" "$HOME/meshes/base-new.rows"
else
  echo "RESULT STOP missing compare outputs rc=$rc"
  exit 3
fi
[ ! -s "$HOME/meshes/failed" ] || { sed 's/^/RESULT FAILED_MODEL /' "$HOME/meshes/failed" | head -20; exit 4; }
exit "$rc"
