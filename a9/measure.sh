#!/bin/bash
# Checks for #14600 and #14738 point 3 that a plain test run does not give.
set -u
D=$(cd "$(dirname "$0")" && pwd); W=$HOME/a9; mkdir -p "$W"
NEW=e2d1c624b36516dd17d9d88be28de420565f808e; READ=12abd896b0; C600=1ce4b76424; OLD=117e95199e
T=rust/processing/src/data_model/refused_tests.rs
[ "$(git rev-parse HEAD)" = $NEW ] || { echo "RC wrong commit $(git rev-parse HEAD)"; exit 1; }
tree(){ git worktree add -q --detach "$W/$1" "$2" && cd "$W/$1"; }
red(){ # red <commit with the old code> <test filters>: the named tests must fail there
  git checkout -q -f "$1" && git checkout -q $NEW -- $T
  local c=$1; shift; cargo test -p ifc-lite-processing --lib -- "$@" > "$W/red$c" 2>&1; echo "RC red-check $* on $c: exit=$? (must not be 0)"
  grep -aE '^test .*(FAILED|ok)$|^test result|^error' "$W/red$c" | cut -c1-200 | head -12; }
build(){ python3 "$D/noise.py"
  exe=$(cargo test --release -p ifc-lite-processing --lib --no-run 2>&1 | tee "$W/b$1" | sed -n 's/.*Executable.*(\(.*\))$/\1/p')
  if [ -n "$exe" ]; then case $exe in /*) ;; *) exe=$PWD/$exe;; esac; cp "$exe" "$W/$1"; else tail -30 "$W/b$1"; echo "RC build $1 failed"; fi; }
# Each part has its own checkout and target folder, so they build side by side. The timing below starts after all of them.
( tree tr $OLD; red $OLD 14600; red $C600 two_refused_records; red $READ is_reported_14600 a_malformed_point a_number_with ) > "$W/o1" 2>&1 &
( tree told $OLD; build old ) > "$W/o2" 2>&1 &
( tree tnew $NEW; build new ) > "$W/o3" 2>&1 &
wait; cat "$W/o1" "$W/o2" "$W/o3"
find -L tests/models -name '*.ifc' -size -200M -size +20k | sort | head -150 > "$W/list"
NOISE_LIST="$W/list" timeout 1500 "$W/new" --ignored --nocapture zz_noise > "$W/noise" 2>&1; echo "RC noise exit=$?"
echo "RC models $(grep -ac '^NOISE' "$W/noise") warned $(grep -a '^NOISE' "$W/noise" | awk -F'\t' '$4!=""' | wc -l) only-missing $(grep -a '^NOISE' "$W/noise" | grep -ac 'data model: referenced records not in the file')"
grep -a '^NOISE' "$W/noise" | awk -F'\t' '$4!=""{n=split($2,a,"/"); print "RC W " a[n] " | " substr($4,1,150)}' | head -40
python3 "$D/missing.py" "$W/missing.ifc"
BIG=$(grep -a '^NOISE' "$W/noise" | awk -F'\t' '$4==""{print $3"\t"$2}' | sort -rn | head -2 | cut -f2)
printf '%s\n' "$W/missing.ifc" $BIG | while read -r f; do for r in 1 2 3; do for v in old new; do
  TIME_FILE="$f" python3 - "$W/$v" <<'P'
import os,re,resource,subprocess,sys
o=subprocess.run([sys.argv[1],'--ignored','--nocapture','zz_time'],capture_output=True,text=True).stdout
m=re.search(r'TIME.*',o); kb=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
print('RC T',os.path.basename(os.environ['TIME_FILE']),os.path.basename(sys.argv[1]),m.group(0) if m else 'NO TIME','peak',kb//1024,'MiB')
P
done; done; done
git status --short | head; echo "RC done"
