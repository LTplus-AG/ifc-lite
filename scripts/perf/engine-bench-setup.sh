#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Reproducibly install external competitor engines (IfcOpenShell in a Python
# venv + latest web-ifc in an isolated Node directory) and build the local
# ifc-lite WASM + native benchmark binaries.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VENV_DIR="${ENGINE_BENCH_VENV:-$HOME/delusion09-venv}"
WEBIFC_DIR="${ENGINE_BENCH_WEBIFC_DIR:-$HOME/delusion09-webifc}"
BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"

[ -f "$HOME/.cargo/env" ] && source "$HOME/.cargo/env"

echo "==> Setting up IfcOpenShell Python venv at $VENV_DIR"
if [ ! -x "$VENV_DIR/bin/python" ]; then
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.12 "$VENV_DIR"
  else
    python3 -m venv "$VENV_DIR"
  fi
fi
if command -v uv >/dev/null 2>&1; then
  uv pip install --python "$VENV_DIR/bin/python" ifcopenshell numpy
else
  "$VENV_DIR/bin/pip" install -q --upgrade ifcopenshell numpy
fi
"$VENV_DIR/bin/python" -c "import ifcopenshell, numpy; print('ifcopenshell', ifcopenshell.version, 'numpy', numpy.__version__)"

echo "==> Setting up latest web-ifc at $WEBIFC_DIR"
mkdir -p "$WEBIFC_DIR"
if [ ! -f "$WEBIFC_DIR/package.json" ]; then
  printf '{"name":"engine-bench-webifc","private":true,"type":"module"}\n' > "$WEBIFC_DIR/package.json"
fi
npm --prefix "$WEBIFC_DIR" install --no-audit --no-fund web-ifc@latest
node -e "import('$WEBIFC_DIR/node_modules/web-ifc/package.json', { with: { type: 'json' } }).then(m => console.log('web-ifc', m.default.version))"

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  echo "==> Building native engine_bench (--release, jobs=$BUILD_JOBS)"
  (cd "$ROOT" && CARGO_BUILD_JOBS="$BUILD_JOBS" cargo build --release -p ifc-lite-processing --example engine_bench)
  echo "==> Building @ifc-lite/wasm (jobs=$BUILD_JOBS)"
  (cd "$ROOT" && CARGO_BUILD_JOBS="$BUILD_JOBS" ./scripts/build-wasm.sh)
fi

echo "==> Setup complete."
