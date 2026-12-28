#!/bin/bash
# Exact panic lines of the failed tests of four candidates, cut into parts of at most 1500 bytes.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
go c1f0b895fb2f39874c7afe3af2bd54ae4dfe3a94
cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance watertightness_census_and_triangulator_invariance -- --exact --nocapture >$W/x.log 2>&1; rc=$?
{
echo "== 7 census rc=$rc $(grep -aE '^test result' $W/x.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}')"
awk '/panicked at/{p=30} p>0{print; p--}' $W/x.log | cut -c1-200
python3 -I - rust/geometry/tests/manifests/watertightness_census.tsv target/watertightness_census.run.tsv <<'PY'
import sys,os
def load(p):
    if not os.path.exists(p): return None
    d={}
    for l in open(p):
        if l.startswith('#') or not l.strip(): continue
        f=l.rstrip('\n').split('\t'); d[(f[0],f[1])]=f
    return d
a,b=load(sys.argv[1]),load(sys.argv[2])
if b is None: print('== 8 no run file at',sys.argv[2]); sys.exit()
keys=[k for k in sorted(set(a)|set(b)) if a.get(k)!=b.get(k)]
print('== 8 changed rows:',len(keys),'(columns: model id rep open tris coll far alt pre strict vol)')
def up(k):
    o,n=a.get(k),b.get(k)
    if not o or not n: return True
    return any(o[i].isdigit() and n[i].isdigit() and int(n[i])>int(o[i]) for i in (3,9))
def show(ks):
    for k in ks:
        o,n=a.get(k),b.get(k)
        print(' '.join(k),'| old',' '.join(o[2:]) if o else '-','| new',' '.join(n[2:]) if n else '-')
if len(keys)<=140: show(keys)
else:
    u=[k for k in keys if up(k)]
    print('open or strict went UP (or row added/removed):',len(u),' other changed rows:',len(keys)-len(u)); show(u[:140])
    if len(u)>140: print('... more UP rows not shown:',len(u)-140)
PY
} > $W/all.txt 2>&1
split -C 1800 -d $W/all.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/all.txt)"
