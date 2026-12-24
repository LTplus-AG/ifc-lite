#!/bin/bash
# Engine size of base and head with CI's wasm-pack, and the new tests against the evaluators of the base (they must fail).
set -uo pipefail
BASE=6c27f8ada0839e0a8ab3921d06c0406dc89772fa; NEW=$(git rev-parse HEAD); R=$PWD; O=$(mktemp -d); bad=0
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
D=rust/geometry/src/processors/advanced_face; export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
t() { cargo test -p ifc-lite-geometry --lib -- _14225 _14733 > "$O/$1.txt" 2>&1; local rc=$?
  echo "RESULT TESTS $1 exit=$rc $(grep -E '^test result' "$O/$1.txt")"; grep -E '^test .*(ok|FAILED)$' "$O/$1.txt" | sed 's/^test .*::/RC /' | sort; [ $rc = 101 ] && grep -q '^test ' "$O/$1.txt" || grep -A8 '^error' "$O/$1.txt" | head -30; }
t with-fix
# The fixes off in place: no second sum, the old cut-off.
sed -i 's/if \[u, v\]\.iter()\.any(/if true || [u, v].iter().any(/' $D/bspline_weights.rs
sed -i 's/if weights\.is_some() { 0\.0 } else { tol::BASIS_EPS }/tol::BASIS_EPS/' $D/bspline.rs
[ "$(git diff --numstat -- $D | awk '{a+=$1; b+=$2} END {print a, b}')" = "2 2" ] || { echo "RESULT STOP the fix was not turned off"; exit 9; }
t without-fix-must-fail; git checkout -q "$NEW" -- $D
exit $bad
