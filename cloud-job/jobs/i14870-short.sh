#!/bin/bash
# i14870-short.sh <commit> <base commit>: the WASM contract test, and where the exporter engine grew.
# Result: ~/job/summary.txt, failures: ~/job/detail-1..3.txt, growth by function: ~/job/growth.txt, end marker: ~/job/done
set -u
RUNNER=$(cd "$(dirname "$0")" && pwd)
SHA=$1 BASE=$2; W=$HOME/job; rm -rf "$W"; mkdir -p "$W/tmp" "$W/tools" "$W/wp"; : > "$W/res"; : > "$W/fail"; : > "$W/growth.txt"
export TMPDIR=$W/tmp/ TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1 NO_COLOR=1
plain() { sed -E "s/$(printf '\033')\[[0-9;]*[A-Za-z]//g" "$@"; }
say() { echo "RESULT $*" | cut -c1-200 | tee -a "$W/res"; }
finish() { say "total $SECONDS s"; cp "$W/res" "$W/summary.txt"; plain "$W/fail" | cut -c1-240 > "$W/f2"
  for i in 1 2 3; do tail -c +$(((i-1)*1700+1)) "$W/f2" | head -c 1700 > "$W/detail-$i.txt"; done; touch "$W/done"; }
trap finish EXIT
stop() { say "STOP $*"; exit 1; }
count() { plain "$1" | grep -aE '^test result|^ *(Tests|Test Files) +[0-9]|^. (tests|pass|fail|skipped) [0-9]|passed|failed' | tr -s ' ' | tail -4 | tr '\n' ' ' | cut -c1-140; }
run() { # name, command: a green step
  local n=$1 t=$SECONDS c; shift; echo "$(date +%T) $n" >> "$W/progress"; "$@" > "$W/$n.log" 2>&1; c=$?
  say "$n exit=$c $((SECONDS-t)) s $(count "$W/$n.log")"
  [ $c = 0 ] || { echo "== $n"; plain "$W/$n.log" | grep -aE -A9 '^error|panicked at|^ *(FAIL|×|✖|❌) |error TS|AssertionError|^Error' | head -45; tail -4 "$W/$n.log"; } >> "$W/fail"; return $c; }
red() { # name, file, sed expression: the tests must fail with it
  local n=$1 f=$2 c; echo "$(date +%T) red $n" >> "$W/progress"; sed -i "$3" "$f"; git diff --quiet HEAD -- rust && { say "without $n: NOTHING WAS CHANGED"; return; }
  "${T[@]}" > "$W/red-$n.log" 2>&1; c=$?; git checkout -q HEAD -- rust
  if grep -qaE '^error(\[|: could not compile)' "$W/red-$n.log"; then say "without $n: DOES NOT COMPILE, no proof"; grep -aE -A6 '^error' "$W/red-$n.log" | head -8 >> "$W/fail"; return; fi
  say "without $n exit=$c (must not be 0): $(grep -aE '^test .*FAILED$' "$W/red-$n.log" | sed -E 's/^test //; s/ \.\.\. FAILED//' | sort -u | tr '\n' ' ')"; }
for c in "$SHA" "$BASE"; do git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$c" || stop "commit $c not found"; done
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" && [ "$(git rev-parse HEAD)" = "$SHA" ] || stop "checkout failed"
say "HEAD $SHA, $(nproc) cores"
run tools npm install --prefix "$W/tools" node@22.23.2 pnpm@10.8.1 || exit 1
export PATH="$W/tools/node_modules/.bin:$PATH"; hash -r
run toolchain bash -c 'cargo --version && rustup run nightly-2025-11-15 rustc --version' || exit 1
( env CI=true pnpm install --frozen-lockfile --reporter=append-only > "$W/install.log" 2>&1; echo $? > "$W/install.rc" ) & INSTALL=$!
D=$W/wp; { curl -fsSL --retry 5 --retry-all-errors -o "$D/a.tgz" https://github.com/wasm-bindgen/wasm-pack/releases/download/v0.15.0/wasm-pack-v0.15.0-x86_64-unknown-linux-musl.tar.gz && echo "c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a  $D/a.tgz" | sha256sum -c --strict && tar -xzf "$D/a.tgz" -C "$D" --strip-components=1; } > "$W/wp.log" 2>&1 || stop "no wasm-pack"
run engine env -u RUSTFLAGS PATH="$D:$PATH" CI=1 IFC_LITE_REQUIRE_FRESH_WASM=1 BUILD_RETAINED=1 bash scripts/build-wasm.sh || exit 1
say "declarations that differ from the committed ones (must be none): $(git diff --name-only -- '*.d.ts' | tr '\n' ' ')"
unset CI; wait $INSTALL; [ "$(cat "$W/install.rc")" = 0 ] || { tail -20 "$W/install.log" >> "$W/fail"; stop "install failed"; }
run build pnpm exec turbo run build --filter=@ifc-lite/export --filter=@ifc-lite/geometry --filter=@ifc-lite/renderer --output-logs=errors-only
run fixtures node scripts/fixtures/fetch-fixtures.mjs
run wasm-contract node scripts/test-wasm-contract.mjs
cp "$W/res" "$W/summary.txt"
# Sizes: the same command for each source. `named` keeps the function names, for the comparison only.
wasm() { local out=$1; shift; env -u RUSTFLAGS PATH="$D:$PATH" CARGO_PROFILE_WASM_EXTRAS_TRIM_PATHS=all CARGO_UNSTABLE_TRIM_PATHS=true CARGO_PROFILE_RELEASE_TRIM_PATHS=all CARGO_UNSTABLE_BUILD_STD=std,panic_abort CONST_RANDOM_SEED=ifc-lite-reproducible-wasm "$@" rustup run nightly-2025-11-15 "$D/wasm-pack" build rust/wasm-bindings --target web --out-dir "$W/$out" --out-name ifc-lite-extras --profile wasm-extras --no-opt --no-default-features --features extras,console_error_panic_hook; }
named() { wasm "$1" CARGO_PROFILE_WASM_EXTRAS_STRIP=false && cp "$(ls -t target/wasm32-unknown-unknown/wasm-extras/*.wasm | head -1)" "$W/$1.wasm"; }
size() { stat -c %s "$W/$1/ifc-lite-extras_bg.wasm"; }
run size-change wasm change; A=$(size change)
for v in map digits; do git apply "$RUNNER/i14870-$v.patch" && { run "size-$v" wasm "$v"; say "exporter engine with $v: $(size $v), against the change $(($(size $v)-A)) bytes"; }; git checkout -q HEAD -- rust; done
run names-change named n-change
git checkout -q "$BASE" -- rust; run size-base wasm base; run names-base named n-base; git checkout -q HEAD -- rust
say "exporter engine: base $(size base), change $A, difference $((A-$(size base))) bytes"
run twiggy cargo install --locked --root "$W/tw" twiggy@0.7.0
for n in base change; do "$W/tw/bin/twiggy" top -n 1000000 -f csv "$W/n-$n.wasm" > "$W/$n.csv"; done
python3 - "$W/base.csv" "$W/change.csv" > "$W/growth.txt" <<'P'
import csv, re, sys, collections
def read(p):
    out = collections.Counter()
    for r in csv.DictReader(open(p)):
        out[re.sub(r'(::h|\[)[0-9a-f]{16}\]?', '', r['Name'])] += int(r['ShallowSize'])
    return out
a, b = read(sys.argv[1]), read(sys.argv[2])
d = sorted(((b[k] - a[k], k) for k in set(a) | set(b) if a[k] != b[k]), reverse=True)
print('sum', sum(x for x, _ in d), 'grew', sum(x for x, _ in d if x > 0), 'shrank', sum(x for x, _ in d if x < 0))
for x, k in d[:45] + d[-10:]: print(f'{x:+} {k[:95]}')
P
say "growth by function: $(head -1 "$W/growth.txt")"
