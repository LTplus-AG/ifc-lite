#!/bin/bash
# For the owner of #14341: engine size of main and of the rebase with CI's wasm-pack, and its two new test files against main's product code (#14782 must fail there).
set -uo pipefail
BASE=f7a7189dadbdeea4989f741cbc19a2639f688ecd; NEW=$(git rev-parse HEAD); R=$PWD; O=$(mktemp -d); bad=0
git cat-file -e "$BASE^{commit}" 2>/dev/null || git fetch -q origin "$BASE" || { echo "RESULT STOP no base"; exit 9; }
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
size base $BASE || bad=1; size new "$NEW" || bad=1; rm -rf "$O/t"
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
T="issue_14115_bspline_profile_csg issue_14262_bspline_profile_knot_scale"
t() { timeout 1500 cargo test -p ifc-lite-geometry --no-fail-fast $(printf -- '--test %s ' $T) > "$O/$1.txt" 2>&1; local rc=$?
  echo "RESULT TESTS $1 exit=$rc (124 is a timeout) $(grep -E '^test result' "$O/$1.txt" | tr '\n' ' ')"
  grep -E '^test .*(ok|FAILED|ignored)$' "$O/$1.txt" | sed 's/^test /RC /' | sort; grep -E -A3 '^error|panicked at' "$O/$1.txt" | cut -c1-240 | head -40; }
# Main's whole tree, with nothing of the rebase but these two files.
git checkout -q --detach "$BASE" && for f in $T; do git checkout -q "$NEW" -- "rust/geometry/tests/$f.rs" || exit 9; done
echo "RESULT RED TREE $(git rev-parse HEAD) plus $(git diff --cached --name-only | tr '\n' ' ')"
t main-code-must-fail; git checkout -q -f --detach "$NEW"
exit $bad
