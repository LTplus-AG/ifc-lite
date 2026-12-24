#!/bin/bash
# wasm.sh size <name=sha>...: engine bytes only.  wasm.sh test <sha>...: full build of each commit, then all tests of the WASM package.
# wasm.sh revert <base>..<sha>...: the revert check as in CI, for each range.
set -uo pipefail; H=$(cd "$(dirname "$0")" && pwd); O=$HOME/meshes-out; mkdir -p "$O"; bad=0; kind=$1; shift
say(){ echo "RESULT $*" | cut -c1-230 | tee -a "$O/out-1.txt"; }
go(){ git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q --depth=20 origin "$1"; git checkout -q -f --detach "$1" && [ "$(git rev-parse HEAD)" = "$1" ] || { say "STOP no commit $1"; exit 2; }; }
if [ "$kind" != revert ]; then
  V=v0.15.0 A=wasm-pack-v0.15.0-x86_64-unknown-linux-musl; D=$HOME/wp; mkdir -p "$D"
  { curl -fsSL --retry 5 --retry-all-errors -o "$D/a.tgz" "https://github.com/wasm-bindgen/wasm-pack/releases/download/$V/$A.tar.gz" && echo "c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a  $D/a.tgz" | sha256sum -c --strict && tar -xzf "$D/a.tgz" -C "$D" --strip-components=1; } ||
    cargo install wasm-pack --version 0.15.0 --locked --root "$D/c" && [ ! -d "$D/c" ] || cp "$D/c/bin/wasm-pack" "$D/"
  export PATH="$D:$PATH"; say "tools $(wasm-pack --version) $(rustup show active-toolchain | head -1 | cut -c1-60)"
fi
case $kind in
size) for x; do git cat-file -e "${x#*=}^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "${x#*=}"; done
  bash "$H/engine-size.sh" "$@" > "$HOME/s.log" 2>&1 || bad=1; cat "$HOME/s.log"; grep -a '^ENGINE' "$HOME/s.log" | while read -r l; do say "$l"; done ;;
test) for s; do go "$s"; t=$SECONDS; env -u RUSTFLAGS CI=1 IFC_LITE_REQUIRE_FRESH_WASM=1 bash scripts/build-wasm.sh > "$HOME/b.log" 2>&1; rc=$?; f=packages/wasm/pkg/ifc-lite_bg.wasm
  say "engine ${s:0:10} build exit=$rc bytes=$(stat -c %s $f) $((SECONDS-t)) s"; [ $rc = 0 ] || { tail -30 "$HOME/b.log"; bad=1; continue; }
  (cd packages/wasm && node --experimental-strip-types --test --test-reporter=tap test/*.test.mjs) > "$HOME/w.log" 2>&1; rc=$?; say "wasm tests ${s:0:10} exit=$rc $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$HOME/w.log" | tr '\n' ' ')"
  (cd packages/wasm && node --experimental-strip-types --test --test-reporter=tap test/socketed-beam.test.mjs) > "$HOME/v.log" 2>&1; say "socketed-beam alone exit=$? $(grep -aE '^# (tests|pass|fail) ' "$HOME/v.log" | tr '\n' ' ')"
  [ $rc = 0 ] || { bad=1; grep -aE '^ *not ok ' "$HOME/w.log" | head -20 | while read -r l; do say "  $l"; done; }; done ;;
revert) for r; do b=${r%%..*} s=${r##*..}; go "$s"; git cat-file -e "$b^{commit}" 2>/dev/null || git fetch -q --depth=20 origin "$b"; git restore -- tests/models; t=$SECONDS
  node scripts/revert-oracle-discover.mjs --base "$b" --output "$HOME/args" && mapfile -d '' -t a < "$HOME/args"
  IFC_LITE_REQUIRE_FIXTURES=1 node scripts/check-test-revert-oracle.mjs --base "$b" --ci --json "${a[@]}" > "$HOME/r.log" 2>&1; rc=$?; cat "$HOME/r.log"
  say "revert ${s:0:10} on ${b:0:10} exit=$rc $((SECONDS-t)) s"; [ $rc = 0 ] || bad=1
  grep -aoE '"(verdict|status|outcome|reason|test|file|target)": *"[^"]{1,150}"|(OBSERVED|INCONCLUSIVE|NOT_OBSERVED)[^"]{0,120}' "$HOME/r.log" | awk '!s[$0]++' | head -40 | sed 's/^/RESULT   /' | tee -a "$O/out-2.txt"; done ;;
esac; say "done $SECONDS s"; exit $bad
