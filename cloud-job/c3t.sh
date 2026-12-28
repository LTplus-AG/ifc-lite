#!/bin/bash
# C3 #14824 trace: measurement only.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
tr14() { go $1; IFC_LITE_PRISM_CUT=0 cargo test -p ifc-lite-geometry --test triangulation_invariance -- --exact trace_14824 --nocapture >$W/$2.log 2>&1; rc=$?
  grep -a '^T14' $W/$2.log > $W/$2.txt; echo "== $2 rc=$rc $(grep -aE '^test result' $W/$2.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
  [ $rc != 0 ] && grep -a -A8 -m1 -E '^error(\[|:)|panicked at' $W/$2.log | head -14; }
{
tr14 40267d17156e70b260f352dcd5b53b294e1d9495 draft
[ -s $W/draft.txt ] || { echo "STOP: no T14 lines from draft"; }
tr14 0c0c62752dad33f8ac82c3c7c6e0671d7cce4dc7 base
cd $W
echo "== a) lines draft=$(wc -l < draft.txt) base=$(wc -l < base.txt)"
for f in draft base; do echo "$f KEEPS_RAW=$(grep -c 'KEEPS RAW' $f.txt) TAKES_SECOND=$(grep -c 'TAKES SECOND' $f.txt)"; done
for f in draft base; do echo "== b) $f KEEPS RAW (-B1)"; grep -n -B1 'KEEPS RAW' $f.txt | head -60; done
for f in draft base; do echo "== c) $f"; grep -nE 'T14 (host|END)' $f.txt | head -40; done
h=$(diff draft.txt base.txt | head -1); echo "== d) first diff hunk: ${h:-none}"
if [ -n "$h" ]; then n=$(echo "$h" | sed -E 's/^([0-9]+).*/\1/'); m=$(echo "$h" | sed -E 's/^[0-9,]+[acd]([0-9]+).*/\1/')
  echo "-- draft from $((n>8?n-8:1))"; sed -n "$((n>8?n-8:1)),$((n+12))p" draft.txt
  echo "-- base from $((m>8?m-8:1))"; sed -n "$((m>8?m-8:1)),$((m+12))p" base.txt; fi
for f in draft base; do echo "== e) $f tail"; tail -25 $f.txt; done
cd $W/repo; go 40267d17156e70b260f352dcd5b53b294e1d9495
cargo test -p ifc-lite-geometry --test issue_1007_real_opening_no_bridge -- --nocapture >$W/i.log 2>&1; rc=$?
echo "== 2 issue_1007 draft rc=$rc"; grep -aE '1007-metrics|^test |^test result|panicked at|^error' $W/i.log
} 2>/dev/null | cut -c1-300 > $W/all.txt
split -C 1700 -d -a 2 $W/all.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/all.txt)"
