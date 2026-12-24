#!/bin/bash
# i14870.sh <commit> <base commit>: compiles the change, runs its tests, shows them red without it,
# builds the engine (declarations and size against the base) and runs the contract and parity tests on it.
# Progress: ~/job/progress, result: ~/job/summary.txt, failures: ~/job/detail-1..3.txt, declarations: ~/job/dts.txt, end marker: ~/job/done
set -u
SHA=$1 BASE=$2; W=$HOME/job; rm -rf "$W"; mkdir -p "$W/tmp" "$W/tools" "$W/wp"; : > "$W/res"; : > "$W/fail"; : > "$W/dts.txt"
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
run compile cargo check -p ifc-lite-export || exit 1
run clippy cargo clippy -p ifc-lite-export --all-targets --keep-going -- -D warnings
T=(cargo test -p ifc-lite-export --no-fail-fast --lib --test step_log_parity -- 14870 step_log parity rust_writer merged_export)
run tests "${T[@]}"; GREEN=$?
run tests-more cargo test -p ifc-lite-export --no-fail-fast --lib --test issue_15019_export_warnings --test issue_14882_quantity_number --test issue_14817_whole_counts --test work_control_project_time --test step_log_replay_overlay_14048 --test schema_bounded_property_parity --test step_target_schema_validation
L=rust/export/src/step_log
if [ $GREEN = 0 ]; then
  red notes $L/rounded.rs 's/^    if !is_given(value, digits) {$/    if value.is_null() \&\& !is_given(value, digits) {/'
  red conversion-filter $L/write.rs 's/if converting { out.keep(rounded, &target) } else { rounded }/if converting \&\& target.is_empty() { out.keep(rounded, \&target) } else { rounded }/'
  red left-out-values $L/write.rs 's/let mut changed = std::mem::take(&mut pass.changed);/let mut changed = Vec::new();/'
  red merge-filter $L/merged.rs 's/finished.keep(changed, &target).into_iter()/changed.into_iter()/'
  red model-warnings $L/merged.rs 's/bake_stats.warnings.iter()/bake_stats.warnings.iter().take(0)/'
  red repeated-ids $L/write.rs 's/pass.warnings.extend(repeats);/pass.warnings.extend(repeats.into_iter().filter(|_| merge_target.is_none()));/'
  red deleted-ids $L/write.rs 's/filter(|&&id| !pass.is_deleted(id))/filter(|_| true)/'
  red class-spelling $L/refilter.rs 's/let class = class.name();/let class = upper;/'
else say "no red proofs, the tests are not green"; fi
# The engine: wasm-pack as the repository pins it.
D=$W/wp; { curl -fsSL --retry 5 --retry-all-errors -o "$D/a.tgz" https://github.com/wasm-bindgen/wasm-pack/releases/download/v0.15.0/wasm-pack-v0.15.0-x86_64-unknown-linux-musl.tar.gz && echo "c09f971ecaed9a2efc80fdcea7a00ef6b53c7fadc8c57d1f61b53a6aa66b668a  $D/a.tgz" | sha256sum -c --strict && tar -xzf "$D/a.tgz" -C "$D" --strip-components=1; } > "$W/wp.log" 2>&1 || stop "no wasm-pack"
engine() { env -u RUSTFLAGS PATH="$D:$PATH" CI=1 IFC_LITE_REQUIRE_FRESH_WASM=1 BUILD_RETAINED=1 bash scripts/build-wasm.sh; }
run engine engine || exit 1
P=packages/wasm; X=$P/pkg-extras/ifc-lite-extras_bg.wasm
say "bytes first-load engine $(stat -c %s $P/pkg/ifc-lite_bg.wasm), exporter engine $(stat -c %s $X)"; NEW=$(stat -c %s $X)
F="$P/pkg/ifc-lite.d.ts $P/pkg-extras/ifc-lite-extras.d.ts $P/pkg-retained/ifc-lite.d.ts"
{ sha256sum $F; git diff -U0 -- $F; } > "$W/dts.txt"; say "declarations changed: $(git diff --name-only -- '*.d.ts' | tr '\n' ' ')"
old() { env -u RUSTFLAGS PATH="$D:$PATH" CARGO_PROFILE_WASM_EXTRAS_TRIM_PATHS=all CARGO_UNSTABLE_TRIM_PATHS=true CARGO_PROFILE_RELEASE_TRIM_PATHS=all CARGO_UNSTABLE_BUILD_STD=std,panic_abort CONST_RANDOM_SEED=ifc-lite-reproducible-wasm rustup run nightly-2025-11-15 "$D/wasm-pack" build rust/wasm-bindings --target web --out-dir "$W/$1" --out-name ifc-lite-extras --profile wasm-extras --no-opt --no-default-features --features extras,console_error_panic_hook; }
# Both sizes with the same command, so that only the source differs.
run size-new old new; git checkout -q "$BASE" -- rust; run size-old old old; git checkout -q HEAD -- rust
M=808ff141012b84cfc94da216e2912c84f130d6a3; git cat-file -e "$M^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$M"
git checkout -q "$M" -- rust && run size-main old main; git checkout -q HEAD -- rust; say "exporter engine: main $(stat -c %s "$W/main/ifc-lite-extras_bg.wasm")"
a=$(stat -c %s "$W/new/ifc-lite-extras_bg.wasm") b=$(stat -c %s "$W/old/ifc-lite-extras_bg.wasm"); say "exporter engine: base $b, change $a, difference $((a-b)) bytes (build-wasm.sh gave $NEW)"
# The packages on this engine. Without wasm-pack in PATH the build takes the engine on disk.
unset CI; wait $INSTALL; say "install exit=$(cat "$W/install.rc")"; [ "$(cat "$W/install.rc")" = 0 ] || { tail -20 "$W/install.log" >> "$W/fail"; exit 1; }
run build pnpm exec turbo run build --filter=@ifc-lite/export --filter=@ifc-lite/geometry --filter=@ifc-lite/renderer --output-logs=errors-only || exit 1
[ "$(stat -c %s $X)" = "$NEW" ] || say "THE ENGINE WAS REPLACED during the package build"
run fixtures node scripts/fixtures/fetch-fixtures.mjs
run wasm-contract node scripts/test-wasm-contract.mjs
git show "$BASE:packages/export/src/merged-bake.ts" > packages/export/src/merged-bake.ts
(cd packages/export && pnpm exec vitest run src/step-log.parity.test.ts) > "$W/red-ts.log" 2>&1; c=$?; git checkout -q HEAD -- packages/export/src/merged-bake.ts
say "without the TypeScript merge rule exit=$c (must not be 0): $(plain "$W/red-ts.log" | grep -aoE '(FAIL|×) .*merged: [a-z0-9-]+' | sed -E 's/.*merged: //' | sort -u | tr '\n' ' ')"
run ts-parity bash -c 'cd packages/export && pnpm exec vitest run src/step-log.parity.test.ts src/rounded'
run types-geometry bash -c 'cd packages/geometry && pnpm run typecheck'
run types-export bash -c 'cd packages/export && pnpm run typecheck'
run ts-export bash -c 'cd packages/export && pnpm exec vitest run --maxWorkers=6'
