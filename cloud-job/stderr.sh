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
{
go cdd97b47fcad64c27ac6de3dd145b53baac84143
t "14762 issue_14762_beam" cargo test -p ifc-lite-processing --test issue_14762_beam
t "14762 issue_14444 mitred wall" cargo test -p ifc-lite-processing --test issue_14444_mitred_wall issue_14444_a_mitred_wall_stays_closed
t "14762 issue_8051 thin patch" cargo test -p ifc-lite-geometry --test triangulation_invariance issue_8051_office_thin_patch
go f785496aeb54bd8d032e4f48e97ed3978dd8a6d5
t "14673 step_log_parity 15062" cargo test -p ifc-lite-export --test step_log_parity session_edited_length_units_follow_renames
t "14673 offset_units" cargo test -p ifc-lite-export --test step_log_units_14673 offset_units_project_unit
go a47e8a54659f22b9ea622e4d430fee9ab9ef4497
t "15248 centre line" cargo test -p ifc-lite-geometry --test issue_15248_profiles a_centre_line_that_crosses_itself
go 168f27406e77fbf8b1793de789cf8d1800264b61
t "14697 touching boxes" cargo test -p ifc-lite-geometry --test issue_14697_touching_openings_sheet no_sheet_stays_between
} > $W/all.txt 2>&1
split -C 1500 -d $W/all.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/all.txt)"
