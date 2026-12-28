#!/bin/bash
# Exact panic lines of the failed tests of four candidates, cut into parts of at most 1500 bytes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
t() { local label=$1; shift; "$@" -- --nocapture --test-threads=1 >$W/x.log 2>&1
  echo "== $label"; awk '/panicked at/{p=14} /^(note: run with|test |failures:)/{p=0} p>0{print; p--}' $W/x.log | cut -c1-220 | head -${LINES_MAX:-30}
  grep -aE '^error(\[|:)' $W/x.log | head -3 | cut -c1-200; }
go a47e8a54659f22b9ea622e4d430fee9ab9ef4497
t "15248 centre line" cargo test -p ifc-lite-geometry --test issue_15248_profiles a_centre_line_that_crosses_itself > $W/c5.txt 2>&1
go f785496aeb54bd8d032e4f48e97ed3978dd8a6d5
t "14673 offset_units" cargo test -p ifc-lite-export --test step_log_units_14673 offset_units_project_unit > $W/n10.txt 2>&1
head -c 900 $W/c5.txt; echo; head -c 800 $W/n10.txt
