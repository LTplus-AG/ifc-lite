#!/bin/bash
# C3 #14824 R4 job D: the rest of the workspace.
C=1bfdaf686710ff3fc58cb37cbb9cc5bacdc7956c; M=c8ba1fe59f8f559520a047620c1a11c5b2997083; RD=a4706b6aaf754717cace7349b9cef0a1372df15b
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$W/tools/bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; echo "-- HEAD ${1:0:8} fixtures rc=$? dirty=$(git status --porcelain | wc -l)"; }
t() { local n=$1; shift; "$@" >$W/$n.log 2>&1; local rc=$?
  echo "$n rc=$rc $(grep -aE '^test result' $W/$n.log | awk '{p+=$4; f+=$6; i+=$8} END{print "pass="p+0" fail="f+0" ign="i+0}') $(grep -aE 'Summary \[' $W/$n.log | sed -E 's/.*\] +//' | tail -1)"
  [ $rc = 0 ] && return
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $W/$n.log | sed -E 's/.*\) +//' | sort -u | head -6 | sed 's/^/ F /' | cut -c1-140
  grep -a -A5 -E 'panicked at|^error(\[|:)' $W/$n.log | grep -av '^note' | awk '!s[$0]++' | head -14 | cut -c1-170 | head -c 700; echo; }
base=787edb0cc5bc0403588430b7dcdce8d5a86add73
export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1
{
go $C
cargo install cargo-nextest --locked --root $W/tools >$W/ni.log 2>&1 || echo "nextest install FAILED"
run=(cargo nextest run --locked --workspace --exclude ifc-lite-geometry --profile ci --no-fail-fast)
"${run[@]}" >$W/D.log 2>&1; rc=$?
echo "D rc=$rc $(grep -a 'Summary \[' $W/D.log | sed -E 's/.*\] +//' | tail -1)"
if [ $rc != 0 ]; then
  grep -a -m6 -E '^error(\[|:)|No space|could not compile' $W/D.log | cut -c1-180
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $W/D.log | sed -E 's/.*\) +//' | sort -u >$W/failed.txt
  echo "failed=$(wc -l <$W/failed.txt)"; head -12 $W/failed.txt | cut -c1-150
  grep -a -A4 'panicked at' $W/D.log | grep -avE '^note|^--' | awk '!s[$0]++' | cut -c1-150 | head -c 600; echo
  if [ -s $W/failed.txt ]; then
    E=$(awk '{printf "%stest(=%s)", (NR>1?" | ":""), $NF}' $W/failed.txt)
    go $base
    "${run[@]}" -E "$E" >$W/base.log 2>&1; rc=$?
    echo "BASE rerun of those rc=$rc $(grep -a 'Summary \[' $W/base.log | sed -E 's/.*\] +//' | tail -1)"
    grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $W/base.log | sed -E 's/.*\) +/BASEFAIL /' | sort -u | head -12 | cut -c1-150
  fi
fi
df -h . | tail -1
} 2>&1
