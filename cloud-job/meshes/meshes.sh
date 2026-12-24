#!/bin/bash
# run.sh K N FRAME base=SHA name=SHA ... : every IFC test model through each version, part K of N; each version against the one before.
# FRAME 1 stores each element around its own origin, as the viewer does. Runs in a checkout with the fixtures loaded.
# The log keeps about 2,000 characters per message, so out-1.txt to out-8.txt hold the result in parts.
set -uo pipefail; H=$(cd "$(dirname "$0")" && pwd); K=$1 N=$2 FR=$3; shift 3; ROOT=$PWD; W=$HOME/meshes; [ -n "${KEEP:-}" ] || rm -rf "$W"; mkdir -p "$W/bin" "$W/tab"; T0=$SECONDS
export CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_LTO=off CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 CARGO_PROFILE_RELEASE_PANIC=unwind
[ "$FR" = 1 ] && export IFC_LITE_LOCAL_FRAME=1
(cd tests/models && find . -type f -iname '*.ifc' -printf '%s\t%P\n' | sort -k1,1rn -k2 | cut -f2 | awk -v k="$K" -v n="$N" 'NR%n==k') > "$W/models.txt"
echo "RESULT part $K of $N frame=$FR models=$(wc -l < "$W/models.txt") cores=$(nproc)"
for v in "$@"; do n=${v%%=*} s=${v#*=} t=$SECONDS
  # KEEP=1: a second call on the same versions uses the programs of the first.
  [ -z "${KEEP:-}" ] || [ ! -x "$W/bin/$n" ] || continue
  git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$s" || { echo "RESULT STOP no commit $n"; exit 2; }
  [ -e "$W/src" ] || git worktree add -q --detach "$W/src" "$s"; git -C "$W/src" checkout -q -f --detach "$s" || exit 2
  d=$W/src/rust/processing/src/processor/diagnostics.rs; grep -q 'const WORST_HOSTS_LIMIT: usize = 16;' "$d" || { echo "RESULT STOP list limit"; exit 2; }
  sed -i 's/const WORST_HOSTS_LIMIT: usize = 16;/const WORST_HOSTS_LIMIT: usize = usize::MAX;/' "$d"; cp "$H/train_table.rs" "$W/src/rust/processing/examples/"
  # SPLIT=1: the seam step of #14552 says how many pairs it compares; only a message, no change to the mesh.
  j=$W/src/rust/geometry/src/router/voids/prism_cut/tjunction_close.rs
  [ -z "${SPLIT:-}" ] || ! grep -q 'max_pairs: usize' "$j" || { sed -i 's/^    if candidates.is_empty() || open_edges.saturating_mul/    if max_pairs != usize::MAX { eprintln!("SPLITPAIRS {}", open_edges.saturating_mul(candidates.len())); }\n&/' "$j"; grep -q SPLITPAIRS "$j" || { echo "RESULT STOP split message"; exit 2; }; }
  (cd "$W/src" && CARGO_TARGET_DIR=$W/target cargo build --locked --release -p ifc-lite-processing --example train_table) > "$W/build-$n.log" 2>&1 || { tail -30 "$W/build-$n.log"; echo "RESULT STOP build $n"; exit 3; }
  cp "$W/target/release/examples/train_table" "$W/bin/$n"; echo "RESULT built $n ${s:0:10} $((SECONDS-t)) s"
done
export W ROOT; one() { local o=${2//\//__}; timeout 1500 "$W/bin/$1" table "$ROOT/tests/models/$2" "$W/tab/$1/$o.tsv" > /dev/null 2> "$W/tab/$1/$o.err" || echo "$1 $2 exit $?" >> "$W/failed"; }; export -f one
P=$(( $(nproc) / 2 )); [ "$P" -ge 1 ] || P=1
for v in "$@"; do n=${v%%=*} t=$SECONDS; rm -rf "$W/tab/$n"; mkdir -p "$W/tab/$n"; RAYON_NUM_THREADS=2 xargs -d '\n' -P "$P" -I{} bash -c 'one "$1" "$2"' _ "$n" {} < "$W/models.txt"
  echo "RESULT table $n files=$(ls "$W/tab/$n" | grep -c 'tsv$') meshes=$(cat "$W/tab/$n"/*.tsv | grep -c '^M') $((SECONDS-t)) s"; done
[ ! -s "$W/failed" ] || sed 's/^/RESULT FAILED /' "$W/failed" | head
cd "$W" || exit 1; p=
# PAIR=first compares every version with the first one, otherwise with the one before it.
for v in "$@"; do n=${v%%=*}; [ -z "$p" ] || { python3 -I "$H/compare.py" "tab/$p" "tab/$n" "$p-$n" --list 9000 > "$p-$n.txt"; grep -E 'PANIC|DIFFER' "$p-$n.txt" | cut -c1-180 | sed 's/^/RESULT /' | head -5; python3 -I "$H/brief.py" "$p-$n.rows" "$p>$n"; }; [ "${PAIR:-}" = first ] && [ -n "$p" ] || p=$n; done
names=(); for v in "$@"; do names+=("${v%%=*}"); done
python3 -I "$H/list.py" tab "${names[@]}" > "$HOME/list-$FR.txt"; grep "^FAILED CUTS" "$HOME/list-$FR.txt" | sed "s/^/RESULT /"
echo "RESULT done $((SECONDS-T0)) s"
