#!/bin/bash
# C3 #14824 census, BASE vs DRAFT: measurement only.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 IFC_LITE_REQUIRE_FIXTURES=1
npm install --silent --prefix $W/tools node@22.23.2 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
go() { git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1" 2>/dev/null; git checkout -q -f --detach "$1"; node scripts/fixtures/fetch-fixtures.mjs >$W/fx.log 2>&1; }
cen() { go $1; rm -f target/watertightness_census.run.tsv
  cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance watertightness_census_and_triangulator_invariance -- --exact --nocapture >$W/$2.log 2>&1; rc=$?
  cp target/watertightness_census.run.tsv $W/$2.tsv 2>/dev/null
  echo "== $2 ${1:0:8} census rc=$rc $(grep -aE '^test result' $W/$2.log | awk '{p+=$4; f+=$6} END{print "passed="p+0" failed="f+0}') tsv_rows=$(grep -vc '^#' $W/$2.tsv)"
  awk '/panicked at/{p=12} p>0{print; p--}' $W/$2.log | cut -c1-200; }
{
cen 787edb0cc5bc0403588430b7dcdce8d5a86add73 base
cp rust/geometry/tests/manifests/watertightness_census.tsv $W/pinned.tsv
cen c1f0b895fb2f39874c7afe3af2bd54ae4dfe3a94 draft
cd $W
python3 -I - pinned.tsv base.tsv draft.tsv <<'PY'
import sys,os
def load(p):
    if not os.path.exists(p): return None
    d={}
    for l in open(p):
        if l.startswith('#') or not l.strip(): continue
        f=l.rstrip('\n').split('\t'); d[(f[0],f[1])]=f
    return d
pin,base,draft=[load(p) for p in sys.argv[1:]]
if base is None or draft is None: print('STOP: missing run tsv', base is None, draft is None); sys.exit()
def keys(a,b): return [k for k in sorted(set(a)|set(b)) if a.get(k)!=b.get(k)]
k1=keys(base,draft)
print('== b) BASE run vs DRAFT run, differing rows:',len(k1),'(B= base raw line, D= draft raw line, tabs shown as spaces)')
for k in k1[:80]:
    print('B', ' '.join(base[k]) if k in base else '- '+' '.join(k)); print('D', ' '.join(draft[k]) if k in draft else '- '+' '.join(k))
if len(k1)>80: print('... more not shown:',len(k1)-80)
k2=keys(pin,base)
print('== a) pinned vs BASE run, differing rows:',len(k2),'(columns: model id rep open tris coll far alt pre strict vol)')
for k in k2[:80]:
    o,n=pin.get(k),base.get(k)
    print(' '.join(k),'| old',' '.join(o[2:]) if o else '-','| new',' '.join(n[2:]) if n else '-')
if len(k2)>80: print('... more not shown:',len(k2)-80)
PY
} > $W/all.txt 2>&1
cut -c1-260 $W/all.txt > $W/cut.txt; split -C 1400 -d -a 2 $W/cut.txt $W/part_; echo "parts: $(ls $W/part_* | wc -l), bytes: $(wc -c < $W/cut.txt)"
