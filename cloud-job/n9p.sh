#!/bin/bash
# N9 14164: panic message of the one failing test.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
go 0f4a0e23a725f6de7b48d2d0fa322aa06ecfb016
cargo test -p ifc-lite-processing --test issue_14136_slab_parts_openings -- --nocapture >$W/x.log 2>&1; echo "rc=$? $(grep -a '^test result' $W/x.log | cut -c1-80)"
grep -a -A12 'panicked at' $W/x.log | cut -c1-220 | head -c 1500
