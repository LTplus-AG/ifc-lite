#!/bin/bash
# temporary measurement
set -u
O=$HOME/job/zz; mkdir -p $O; export CARGO_PROFILE_PROFILING_LTO=off CARGO_PROFILE_PROFILING_CODEGEN_UNITS=16 CARGO_TERM_COLOR=never
export PATH="$HOME/.cargo/bin:$PATH"
(node scripts/fixtures/fetch-fixtures.mjs > $O/fix.log 2>&1) & FIX=$!
cargo build --profile profiling -p ifc-lite-geometry --test zz_r3_probe > $O/b1.log 2>&1 || { grep -A8 '^error' $O/b1.log | head -60 >> $O/out.txt; echo "RESULT probe build failed"; }
cargo build --profile profiling -p ifc-lite-processing --example zz_hash > $O/b2.log 2>&1 || { grep -A8 '^error' $O/b2.log | head -40 >> $O/out.txt; echo "RESULT hash build failed"; }
R3=a timeout 1500 cargo test --profile profiling -p ifc-lite-geometry --test zz_r3_probe -- --nocapture 2>&1 | grep -E '^ZZ|14931' >> $O/out.txt
wait $FIX
export B=$PWD/target/profiling/examples/zz_hash O
find -L tests/models -iname '*.ifc' -size +0 -printf '%s %p\n' | sort -rn | cut -d' ' -f2- > $O/list
one() { n=$(echo "$1" | md5sum | cut -c1-8); RAYON_NUM_THREADS=2 timeout 1200 "$B" "$1" > $O/f-$n.txt 2>/dev/null || echo "BAD $? $1" >> $O/bad.txt; }; export -f one
tr '\n' '\0' < $O/list | xargs -0 -P2 -I{} bash -c 'one "$1"' _ {}
cat $O/f-*.txt | grep '^ZZ ' > $O/fixtures.txt
cat $O/f-*.txt | grep '^ZZH ' | sort > $O/hashes.txt
{ echo "fixtures listed $(wc -l < $O/list), hashed $(wc -l < $O/hashes.txt), digest of all hashes $(sha256sum < $O/hashes.txt | cut -c1-32)"; cat $O/bad.txt 2>/dev/null; } >> $O/out.txt
python3 - >> $O/out.txt <<'P'
import re,os
best={}
for l in open(os.path.expanduser('~/job/zz/fixtures.txt')):
    name=os.path.basename(re.match(r'ZZ (.*?) esc_peak',l).group(1))[:44].replace(' ','_')
    for k,v in re.findall(r'(\w+_peak)=(\d+)',l): best.setdefault(k,[]).append((int(v),name))
    for k,t,v in re.findall(r'\| (\w+) (\d+)ms sum=\d+ peak=(\d+)',l): best.setdefault(k,[]).append((int(v),name)); best.setdefault(k+'_ms',[]).append((int(t),name))
for k in sorted(best): print('PEAK',k,*[f'{v}:{n}' for v,n in sorted(best[k],reverse=True)[:4] if v])
P
split -C 1700 -d -a 2 $O/out.txt $O/part-
echo RESULT done
