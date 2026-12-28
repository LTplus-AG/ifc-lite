#!/bin/bash
# #15456 R5 golden confirm: server route goldens with regeneration off, then the server crate.
H=454101089a2b3936f0bf436155686159801f4e71
W=$HOME/r5; mkdir -p $W/tools/bin; cd "$(git rev-parse --show-toplevel)"
git cat-file -e "$H^{commit}" 2>/dev/null || git fetch -q origin "$H"
git worktree add -q --detach $W/repo $H && cd $W/repo || { echo STOP checkout; exit 1; }
export CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_INCREMENTAL=0
unset IFC_LITE_REPIN_GOLDEN
echo "HEAD $(git rev-parse HEAD | cut -c1-12) tree=$(git rev-parse 'HEAD^{tree}' | cut -c1-12)"
node scripts/fixtures/fetch-fixtures.mjs >$W/f.log 2>&1; a=$?; node scripts/fixtures/fetch-fixtures.mjs --check >>$W/f.log 2>&1; echo "fixtures rc=$a check=$?"
{ curl --proto '=https' -fsSL --retry 2 https://get.nexte.st/latest/linux | tar -xz -C $W/tools/bin; } >$W/n.log 2>&1 || cargo install cargo-nextest --locked --root $W/tools >>$W/n.log 2>&1
export PATH="$W/tools/bin:$PATH"
cargo test --locked -p ifc-lite-server route_golden_tests >$W/g.log 2>&1; echo "route_golden rc=$? $(grep -a '^test result' $W/g.log | awk '{p+=$4; f+=$6} END{print "passed="p" failed="f}')"
git diff --exit-code HEAD -- apps/server/tests/golden >/dev/null; echo "golden-diff rc=$?"
cargo nextest run --locked -p ifc-lite-server --profile ci >$W/s.log 2>&1; echo "nextest-server rc=$? $(grep -a 'Summary \[' $W/s.log | sed 's/.*] *//')"
grep -a -E '^ *FAIL \[' $W/s.log | head -5 | cut -c1-160; grep -a -h -A4 'panicked at' $W/g.log $W/s.log | head -c 600
echo "tracked changes: $(git status --porcelain | wc -l)"
