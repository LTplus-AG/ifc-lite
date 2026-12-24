#!/bin/bash
# temporary measurement
set -u
O=$HOME/job/zz; mkdir -p $O; export CARGO_PROFILE_PROFILING_LTO=off CARGO_PROFILE_PROFILING_CODEGEN_UNITS=16 CARGO_TERM_COLOR=never
export PATH="$HOME/.cargo/bin:$PATH"
node scripts/fixtures/fetch-fixtures.mjs > $O/fix.log 2>&1
cargo test --profile profiling -p ifc-lite-geometry --test zz_r3_probe --no-run > $O/b1.log 2>&1 || { grep -A8 '^error' $O/b1.log | head -60 > $O/out.txt; echo "RESULT build failed"; }
R3=a timeout 1500 cargo test --profile profiling -p ifc-lite-geometry --test zz_r3_probe -- --nocapture 2>&1 | grep -E '^ZZ|14931' >> $O/out.txt
cargo build --profile profiling -p ifc-lite-processing --example mesh_census > $O/b2.log 2>&1 || grep -A8 '^error' $O/b2.log | head -40 >> $O/out.txt
B=$(find target/profiling/examples -maxdepth 1 -name mesh_census | head -1)
find -L tests/models -iname '*.ifc' -size +0 | sort > $O/list
n=0; while read -r f; do timeout 900 $B "$f" > $O/c.txt 2> $O/c.err; rc=$?; n=$((n+1)); grep -E '^ZZ' $O/c.txt | sed "s/^ZZ [^ ]*/ZZF $(basename "$f" | tr ' /' '__' | cut -c1-40)/" >> $O/fixtures.txt; [ $rc = 0 ] || echo "BAD $rc $f" >> $O/out.txt; done < $O/list
echo "fixtures run: $n" >> $O/out.txt
python3 - >> $O/out.txt <<'P'
import re,os
best={}
for l in open(os.path.expanduser('~/job/zz/fixtures.txt')):
    name=l.split()[1]
    for k,v in re.findall(r'(\w+_peak)=(\d+)',l): best.setdefault(k,[]).append((int(v),name))
    for k,t,v in re.findall(r'\| (\w+) (\d+)ms sum=\d+ peak=(\d+)',l): best.setdefault(k,[]).append((int(v),name)); best.setdefault(k+'_ms',[]).append((int(t),name))
for k in sorted(best): print('PEAK',k,*[f'{v}:{n}' for v,n in sorted(best[k],reverse=True)[:4] if v])
P
split -C 1700 -d -a 2 $O/out.txt $O/part-
echo RESULT done
