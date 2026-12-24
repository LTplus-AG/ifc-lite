#!/bin/bash
# #14718 and point 6 of #14738: clippy, the Rust tests of three crates, the two
# TypeScript test files, and the new tests against the old behaviour.
set -u
W=$HOME/a9h; mkdir -p "$W/bin"; NEW=${1:?commit}; M=rust/processing/src/data_model/metadata.rs
[ "$(git rev-parse HEAD)" = "$NEW" ] || { echo "RC wrong commit $(git rev-parse HEAD)"; exit 1; }
curl --proto '=https' -fsSL --retry 3 https://get.nexte.st/latest/linux | tar -xz -C "$W/bin" || cargo install cargo-nextest --locked --root "$W"
export PATH="$W/bin:$PATH" CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1
part(){ local n=$1 t=$SECONDS; shift; "$@" > "$W/$n.log" 2>&1; echo "RC $n exit=$? $((SECONDS-t)) s $(grep -aE '^ *Summary |^test result| Tests  |^. (pass|fail) ' "$W/$n.log" | cut -c1-150 | tr -s ' ' | tr '\n' ' ')" > "$W/$n.rc"; }
clip(){ CARGO_TARGET_DIR="$W/clippy" cargo clippy --workspace --all-targets -- -D warnings; }
tests(){ export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only
  cargo nextest run -p ifc-lite-core -p ifc-lite-processing -p ifc-lite-server --profile ci; }
parser(){ pnpm --filter @ifc-lite/parser exec vitest run src/refused-record-load.test.ts; }
viewer(){ TEST_PATTERN='serverDataModel' pnpm --filter @ifc-lite/viewer run test; }
part clippy clip & part tests tests & part parser parser & part viewer viewer & wait
cat "$W"/{clippy,tests,parser,viewer}.rc
for n in clippy tests parser viewer; do grep -q 'exit=0' "$W/$n.rc" || { echo "--- $n"; grep -aE -A14 '^error|^ *(FAIL|SIGABRT|TIMEOUT) +\[|^ *not ok |AssertionError|FAIL  ' "$W/$n.log" | head -80; }; done
# The old behaviour: a refused container gets no row. The new tests must fail.
sed -i 's/ && is_spatial_type(job.type_name) =>/ \&\& is_spatial_type(job.type_name) \&\& job.id == 0 =>/' $M; git diff --stat | tail -1
part red cargo nextest run -p ifc-lite-processing -p ifc-lite-server --no-fail-fast 14718
cat "$W/red.rc"; echo "RC the line above must not be exit=0"; grep -aE '^ *(FAIL|PASS) +\[' "$W/red.log" | sort -u | cut -c1-170
git checkout -q -- $M
# Two suspected faults outside #14718: print what the code does today.
python3 "$(dirname "$0")/findings.py"
cargo test -p ifc-lite-processing -p ifc-lite-export --lib -- --nocapture zz_finding > "$W/find.log" 2>&1; echo "RC findings exit=$?"
grep -aoE 'RC (CITY|UNIT) .*' "$W/find.log" | cut -c1-190; grep -aE -A8 '^error' "$W/find.log" | head -20
git checkout -q -- rust; echo "RC done"
