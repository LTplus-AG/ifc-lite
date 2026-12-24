#!/bin/bash
# Runs in the prepared checkout of the change: types, TypeScript and Rust tests, and both red without the fix.
B=2c191f8a23ff903b39852658fc59d3c05999dce2; L=$(mktemp -d); git cat-file -e "$B^{commit}" 2>/dev/null || git fetch -q --depth=1 origin $B
export IFC_LITE_REQUIRE_FIXTURES=1 CARGO_TERM_COLOR=never NO_COLOR=1
plain() { sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$1"; }
pick() { plain "$1" | grep -aE '^ *(Tests|Test Files) +[0-9]|^test result' | tr -s ' ' | tail -4 | tr '\n' ' ' | cut -c1-150; }
green() { local n=$1; shift; "$@" > "$L/$n" 2>&1; local c=$?; echo "RESULT $n exit=$c $(pick "$L/$n")"; [ $c = 0 ] || plain "$L/$n" | grep -aE -A8 '^ *(FAIL|×) |AssertionError|error TS|^error|panicked at|FAILED$' | head -50; }
red() { local n=$1; shift; git diff --quiet HEAD -- packages rust && { echo "RESULT without $n: NOTHING WAS CHANGED"; return; }
  "$@" > "$L/red" 2>&1; local c=$?; git checkout -q HEAD -- packages rust; echo "RESULT without $n exit=$c (must not be 0) $(pick "$L/red")"
  plain "$L/red" | grep -aE '^ *(×|FAIL) |^test .*FAILED$|^error' | sort -u | cut -c1-150 | sed 's/^ */RESULT   fell: /' | head -14; }
V="pnpm --filter @ifc-lite/export exec vitest run"; F=packages/export/src/attribute-real-slots.ts; T=rust/export/src/generated/step_log_tables.rs
green types-export pnpm --filter @ifc-lite/export run typecheck
green tests-export $V
green tests-create pnpm --filter @ifc-lite/create exec vitest run
green table node scripts/generate-step-log-tables.mjs --check
green clippy cargo clippy -p ifc-lite-export --all-targets -- -D warnings
green tests-rust cargo test -p ifc-lite-export --no-fail-fast
[ -s "$L/tests-rust" ] && plain "$L/tests-rust" | grep -aE '^test .*FAILED$' | sort -u | head -12 | sed 's/^/RESULT   /'
git checkout -q $B -- $F; red ts $V src/attribute-real-slots.test.ts src/step-log.parity.test.ts
git checkout -q $B -- $T; red rust cargo test -p ifc-lite-export --test step_log_parity
