#!/bin/bash
# C3 #14824 D14 dump: measurement only.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
du14() { go $1; cargo test -p ifc-lite-geometry --test triangulation_invariance -- --exact dump_14824 --nocapture >$W/$2.log 2>&1; rc=$?
  grep -a '^D14' $W/$2.log > $W/$2.txt; echo "== $2 ${1:0:8} rc=$rc $(grep -aE '^test result' $W/$2.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}') D14_lines=$(wc -l < $W/$2.txt)"
  [ $rc != 0 ] && grep -a -A8 -m1 -E '^error(\[|:)|panicked at' $W/$2.log | head -14; cat $W/$2.txt; }
{
du14 ac78d645639a6b8eaa7ad5cfe6f5e0cf72f56d1e draft
du14 524007a2ded84caad288319fa90e776bbd54d171 base
} > $W/all.txt 2>/dev/null
cut -c1-260 $W/all.txt > $W/cut.txt; split -C 1400 -d -a 2 $W/cut.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/cut.txt)"
