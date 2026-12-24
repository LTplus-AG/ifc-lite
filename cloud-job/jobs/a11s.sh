#!/bin/bash
# Engine size of the commit with CI's wasm-pack. Main f7a7189dad has 5259075 bytes, built the same way.
set -uo pipefail
NEW=$(git rev-parse HEAD); R=$PWD; O=$(mktemp -d); bad=0
n=wasm-pack-v0.15.0-x86_64-unknown-linux-musl
curl -fsSL --retry 5 --retry-all-errors -o "$O/w.tgz" "https://github.com/wasm-bindgen/wasm-pack/releases/download/v0.15.0/$n.tar.gz" \
  && echo "c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a  $O/w.tgz" | sha256sum --check --strict --quiet \
  && mkdir -p "$O/bin" && tar -xzf "$O/w.tgz" -C "$O/bin" --strip-components=1 "$n/wasm-pack" || { echo "RESULT STOP no wasm-pack"; exit 9; }
export PATH="$O/bin:$PATH"; wasm-pack --version
git clone -q --shared --no-checkout "$R" "$O/src" || exit 9
size() { # name commit: stops the build once the engine is there, before the separate payloads
  local f=$O/src/packages/wasm/pkg/ifc-lite_bg.wasm t=$SECONDS p
  git -C "$O/src" checkout -q -f --detach "$2" || return 9; rm -f "$f"
  setsid env -u RUSTFLAGS -C "$O/src" CI=1 IFC_LITE_REQUIRE_FRESH_WASM=1 CARGO_TARGET_DIR="$O/t" bash scripts/build-wasm.sh > "$O/$1.log" 2>&1 & p=$!
  while kill -0 $p 2>/dev/null && [ ! -s "$f" ] && [ $((SECONDS-t)) -lt 2400 ]; do sleep 5; done
  sleep 3; kill -TERM -- -$p 2>/dev/null; wait $p 2>/dev/null
  if [ -s "$f" ]; then echo "RESULT ENGINE $1 $2 bytes=$(stat -c %s "$f") secs=$((SECONDS-t))"
  else echo "RESULT ENGINE $1 NO FILE secs=$((SECONDS-t))"; tail -15 "$O/$1.log" | cut -c1-300; return 1; fi; }
size new "$NEW"
