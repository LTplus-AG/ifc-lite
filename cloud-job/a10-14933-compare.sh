#!/bin/bash
# compare.sh <base sha> <branch sha> [parallel] : run in a repository checkout. Result in ~/cmp/diff.txt
set -u; H=$(cd "$(dirname "$0")" && pwd); W=$HOME/cmp; mkdir -p "$W"; P=${3:-4}
for s in base:$1 branch:$2; do n=${s%%:*} c=${s#*:}
  git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q origin "$c"
  git worktree add -q --detach "$W/$n" "$c"; cp "$H/zz_elem_census.rs" "$W/$n/rust/processing/examples/"
done
( cd "$W/base" && node scripts/fixtures/fetch-fixtures.mjs > "$W/fixtures.log" 2>&1; tail -2 "$W/fixtures.log" )
for n in base branch; do ( cd "$W/$n" && CARGO_TARGET_DIR="$W/target-$n" cargo build --profile server-release -p ifc-lite-processing --example zz_elem_census > "$W/build-$n.log" 2>&1; echo "build $n $? $(git rev-parse HEAD)" ); done
# biggest models first, so the last ones do not run alone
( cd "$W/base" && find tests/models -name '*.ifc' -printf '%s %p\n' | sort -rn | cut -d' ' -f2- ) > "$W/models"
one() { W=$1; n=$2; m=$3; o=$(echo "$m" | tr '/ ' '__'); ( cd "$W/base" && timeout 1500 "$W/target-$n/server-release/examples/zz_elem_census" "$m" > "$W/out-$n/$o.tsv" 2>> "$W/run-$n.log" ) || echo "FAILED $n $m" >> "$W/failed"; }
export -f one; mkdir -p "$W/out-base" "$W/out-branch"; : > "$W/failed"
while read -r m; do printf '%s\0%s\0%s\0' "$W" base "$m"; printf '%s\0%s\0%s\0' "$W" branch "$m"; done < "$W/models" | xargs -0 -P "$P" -n 3 bash -c 'one "$@"' _
for n in base branch; do cat "$W/out-$n"/*.tsv | sort > "$W/$n.tsv"; done
{ echo "models $(wc -l < "$W/models")"; cat "$W/failed"; python3 "$H/diff.py" "$W/base.tsv" "$W/branch.tsv"; } > "$W/diff.txt"
sed "s/^/RESULT /" "$W/diff.txt" | cut -c1-200; cat "$W/failed"; tail -1 "$W/diff.txt"
