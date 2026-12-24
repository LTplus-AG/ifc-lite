#!/bin/bash
# i14870-compile.sh <commit of #14870> <commit of #15029 on top of it>: compiles both and runs the Rust tests they share.
# Result: ~/job/summary.txt, failures: ~/job/detail-1..3.txt, end marker: ~/job/done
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
run toolchain cargo --version || exit 1
run compile cargo check -p ifc-lite-export -p ifc-lite-wasm || exit 1
run clippy cargo clippy -p ifc-lite-export -p ifc-lite-wasm --all-targets --keep-going -- -D warnings
P=(cargo test -p ifc-lite-export --no-fail-fast --test step_log_parity --test step_log_select_parity)
run shared-cases "${P[@]}"
run tests cargo test -p ifc-lite-export --no-fail-fast --lib --test issue_15019_export_warnings --test issue_14882_quantity_number --test issue_14817_whole_counts --test issue_14624_source_record_order --test step_writer_refusals --test step_log_replay_overlay_14048
cp "$W/res" "$W/summary.txt"
git checkout -q --detach "$BASE" || stop "no checkout of #15029"; say "now #15029 $(git rev-parse HEAD)"
run clippy-15029 cargo clippy -p ifc-lite-export --test step_log_parity -- -D warnings
run shared-cases-15029 "${P[@]}"
