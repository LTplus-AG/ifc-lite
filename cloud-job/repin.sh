#!/bin/bash
# ASTRA 15102: compact golden changes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
export CARGO_PROFILE_TEST_OPT_LEVEL= CARGO_PROFILE_DEV_OPT_LEVEL=; unset CARGO_PROFILE_TEST_OPT_LEVEL CARGO_PROFILE_DEV_OPT_LEVEL
go 12277b90ae94ad200cef3b84da065eec9d0178e2
{
echo "HEAD $(git rev-parse HEAD) CI=${CI:-unset} dirty_before=$(git status --porcelain | wc -l)"
IFC_LITE_REPIN_GOLDEN=1 env -u CI cargo test -p ifc-lite-server route_golden_tests >$W/s.log 2>&1; echo "server exit=$? $(grep -a '^test result' $W/s.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
IFC_LITE_REPIN_GOLDEN=1 env -u CI cargo test -p ifc-lite-ffi ffi_parse_buffers_match_their_pins >$W/f.log 2>&1; echo "ffi exit=$? $(grep -a '^test result' $W/f.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
python3 -m venv $W/v >$W/p.log 2>&1 && $W/v/bin/pip install -q maturin pytest >>$W/p.log 2>&1 && $W/v/bin/maturin build --release -m rust/python/Cargo.toml -o $W/whl >>$W/p.log 2>&1 && $W/v/bin/pip install -q --force-reinstall $W/whl/*.whl >>$W/p.log 2>&1; echo "wheel exit=$?"
env -u CI IFC_LITE_REPIN_GOLDEN=1 $W/v/bin/python -m pytest -q rust/python/tests/test_golden.py >$W/t.log 2>&1; echo "python exit=$? $(tail -1 $W/t.log)"
echo "== status"; git status --porcelain
echo "== changed cases"; git diff -U3 -- apps/server/tests/golden rust/ffi/tests/golden rust/python/tests/golden | python3 -I -c "import sys,re
f=c=None
for l in sys.stdin:
  if l.startswith('+++'): f=l.split('/')[-1].strip(); continue
  m=re.match(r'.\s*\"([^\"]+)\": \{',l)
  if m: c=m.group(1)
  if l[:1] in '+-' and not l.startswith('---'): print(f,c,l[0],l[1:].strip().rstrip(','))
"
} > $W/all.txt 2>&1
cat $W/all.txt
