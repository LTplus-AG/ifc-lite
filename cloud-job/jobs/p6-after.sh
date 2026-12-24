#!/bin/bash
# After cloud-run.sh "checks" ended: engine from this commit, package builds, geometry tests, audit of the test types.
W=$HOME/job; O=$HOME/p6; mkdir -p "$O/bin" "$O/tmp"
until [ -f "$W/done" ]; do sleep 5; done
export PATH="$O/bin:$W/tools/node_modules/.bin:$PATH" TMPDIR=$O/tmp/ TURBO_TELEMETRY_DISABLED=1
cd "$W/repo" || { echo "RESULT STOP no checkout" > "$O/short.txt"; touch "$O/done"; exit 1; }
say() { echo "$*" >> "$O/short.txt"; }
step() { local n=$1 t=$SECONDS rc; shift; "$@" > "$O/$n.log" 2>&1; rc=$?; say "RESULT $n exit=$rc $((SECONDS-t)) s"
  sed -E "s/$(printf '\033')\[[0-9;]*[A-Za-z]//g" "$O/$n.log" | grep -aE '^ *(Test Files|Tests) +[0-9]|^ *(FAIL|×) |error TS' | cut -c1-200 | awk '!s[$0]++' | head -25 >> "$O/short.txt"
  [ $rc = 0 ] || tail -12 "$O/$n.log" | cut -c1-240 >> "$O/short.txt"; return $rc; }
say "HEAD $(git rev-parse HEAD)"
engine() {
  local n=wasm-pack-v0.15.0-x86_64-unknown-linux-musl
  rustup toolchain install nightly-2025-11-15 --profile minimal -c rust-src -t wasm32-unknown-unknown \
  && curl -fsSL --retry 5 -o "$O/w.tgz" "https://github.com/wasm-bindgen/wasm-pack/releases/download/v0.15.0/$n.tar.gz" \
  && echo "c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a  $O/w.tgz" | sha256sum --check --strict --quiet \
  && tar -xzf "$O/w.tgz" -C "$O/bin" --strip-components=1 "$n/wasm-pack" \
  && rm -f packages/wasm/pkg/ifc-lite_bg.wasm && env -u RUSTFLAGS CI=1 IFC_LITE_REQUIRE_FRESH_WASM=1 bash scripts/build-wasm.sh \
  && [ -s packages/wasm/pkg/ifc-lite_bg.wasm ]; }
if step engine engine; then
  step build pnpm exec turbo run build --filter='./packages/*' --concurrency=4 --output-logs=errors-only
  step geometry-tests pnpm --dir packages/geometry test
fi
step typecheck-tests node scripts/typecheck-tests.mjs --audit
say "tracked changes: $(git status --short | wc -l)"; touch "$O/done"
