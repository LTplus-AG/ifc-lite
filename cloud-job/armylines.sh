#!/bin/bash
# Exact panic lines of the failed tests of four candidates, cut into parts of at most 1500 bytes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
t() { local label=$1; shift; "$@" >$W/x.log 2>&1; local rc=$?
  cp $W/x.log "$W/full-$(echo $label | tr -cd 'a-z0-9_').log"
  echo "== $label rc=$rc"; grep -aE '1007-metrics|^test result' $W/x.log
  awk '/panicked at/{p=1} /^(note: run with|test |failures:|running )/{p=0} p' $W/x.log
  grep -aiE 'failures' $W/x.log | grep -avE '^failures:$|^test result'
  grep -aE '^error(\[|:)' $W/x.log | head -3; }
G="cargo test -p ifc-lite-geometry --no-fail-fast"; E="cargo test -p ifc-lite-export --no-fail-fast"
{
go 26def26c4aa82f9bf3503c4c9f531cb6b86fbf3f
t "a3-15065 merged_unit_verdict_parity" $E --test merged_unit_verdict_parity -- --nocapture
go 3db8ca801f8c4fddd45c0a2952e2a9d31c6f8f2f
t "a9-15104 step_log_kept_set_global_id_12616" $E --test step_log_kept_set_global_id_12616 a_type_objects_related_quantity_set_gets_new_global_ids -- --nocapture
go 998c0019b4cf8cc3938ba0d836ad0dbdcbcf4263
t "n13 cpu_cap" $G --lib an_incomplete_cpu_cap_on_a_sanitized_ring_stays_on_cpu -- --nocapture
t "n13 issue_129" $G --test triangulation_invariance issue_129_mixed_bool2d_residual_preserves_established_topology -- --nocapture
t "n13 office_92642" $G --test issue_14671_composite_join office_92642 -- --nocapture
} > $W/all.txt 2>&1
split -C 1800 -d $W/all.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/all.txt)"
