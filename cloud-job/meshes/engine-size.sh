#!/bin/bash
# engine-size.sh NAME=COMMIT...: raw size of the engine WASM at each commit. Builds in an own clone, below the job's target folder.
# build-wasm.sh installs the engine before its separate payloads, so each build is stopped once the engine file is there.
set -uo pipefail
R=$(git rev-parse --show-toplevel); W=$(mktemp -d "${CARGO_TARGET_DIR:-$R/target}/engine-size.XXXX") || exit 9; d=$W/src; bad=0
trap 'rm -rf "$W"' EXIT
git clone -q --shared --no-checkout "$R" "$d" || exit 9
for x; do n=${x%%=*}; c=$(git -C "$R" rev-parse "${x#*=}^{commit}") || { bad=9; continue; }
  f=$d/packages/wasm/pkg/ifc-lite_bg.wasm; t=$SECONDS
  git -C "$d" checkout -q -f --detach "$c" || { bad=9; continue; }
  rm -f "$f"
  setsid env -u RUSTFLAGS -C "$d" CI=1 IFC_LITE_REQUIRE_FRESH_WASM=1 CARGO_TARGET_DIR="$W/t" bash scripts/build-wasm.sh > "$W/$n.log" 2>&1 & p=$!
  while kill -0 $p 2>/dev/null && [ ! -s "$f" ] && [ $((SECONDS-t)) -lt 2400 ]; do sleep 5; done
  sleep 3; kill -TERM -- -$p 2>/dev/null; wait $p 2>/dev/null
  if [ -s "$f" ]; then echo "ENGINE $n commit=$c bytes=$(stat -c %s "$f") gzip=$(gzip -9c "$f" | wc -c) sha256=$(sha256sum "$f" | cut -c1-16) secs=$((SECONDS-t))"
  else echo "ENGINE $n NO FILE secs=$((SECONDS-t))"; tail -15 "$W/$n.log" | cut -c1-300; bad=1; fi
done; exit $bad
