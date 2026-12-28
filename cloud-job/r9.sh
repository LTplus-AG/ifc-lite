#!/bin/bash
# #15658 R9 test-only delta: workspace clippy, flap_clip_tests on the candidate and on parent + tests only.
H=7647a573d110256176fc1681a8bddd10280f4da0; RED=$1
W=$HOME/r9; mkdir -p $W; cd "$(git rev-parse --show-toplevel)"
for s in $H $RED; do git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s"; done
git worktree add -q --detach $W/repo $H && cd $W/repo || { echo STOP checkout; exit 1; }
export CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_INCREMENTAL=0
echo "HEAD $(git rev-parse HEAD | cut -c1-12) tree=$(git rev-parse 'HEAD^{tree}' | cut -c1-12)"
node scripts/fixtures/fetch-fixtures.mjs >$W/f.log 2>&1; a=$?; node scripts/fixtures/fetch-fixtures.mjs --check >>$W/f.log 2>&1; echo "fixtures rc=$a check=$?"
cargo clippy --workspace --all-targets -- -D warnings >$W/c.log 2>&1; echo "clippy-workspace rc=$?"; grep -a -A4 '^error' $W/c.log | head -6 | cut -c1-120
rm -rf target; export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
t() { local n=$1; cargo test --locked -p ifc-lite-geometry --lib flap_clip_tests >$W/$n.log 2>&1; echo "$n rc=$? $(grep -a '^test result' $W/$n.log | awk '{p+=$4; f+=$6} END{print "passed="p" failed="f}')"; }
t candidate
grep -a 'fold_across_only_split_intervals' $W/candidate.log | head -2 | sed 's/.*flap_clip_tests:://' | cut -c1-120
grep -a -E '^test .* FAILED$' $W/candidate.log | head -6; grep -a -h -A3 'panicked at' $W/candidate.log | head -c 500
echo "tracked changes: $(git status --porcelain | wc -l)"
git checkout -q -f --detach $RED && echo "RED $(git rev-parse 'HEAD^{tree}' | cut -c1-12)" && t red
grep -a -E '^test .* FAILED$' $W/red.log | sed -E 's/^test .*::(.*) \.\.\. FAILED$/F \1/'
echo "panic sites: $(grep -a -o 'flap_clip_tests.rs:[0-9]*' $W/red.log | sort | uniq -c | tr -s ' ' | tr '\n' ' ')"
