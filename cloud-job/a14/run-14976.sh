#!/usr/bin/env bash
# #14976: volume tests on commit 1 (expected red) and on commit 2 (expected
# green), then the existing opening and void tests and clippy on commit 2.
# Usage: bash run-14976.sh   (inside a clone of ifc-lite that has both commits)
# 4 cores, 16 GB, at most 85 minutes. Only the summary at the end is needed.
set -u
RED=499df2b63ff11b079fd2b0c035e7ca4ff83e781b
FIX=5ebe425c8837581cba7657d207e1b3b4f7daf683
END=$((SECONDS + 85 * 60))
REPO=$(git rev-parse --show-toplevel) || exit 2
W=$(mktemp -d)
export CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=4 CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_TERM_COLOR=never

# step <minutes> <log> <command...>: never stops the script, keeps the exit code.
step() {
  local limit=$(($1 * 60)) log=$2 left=$((END - SECONDS)) from=$SECONDS; shift 2
  if ((left < 60)); then echo "NOT RUN, no time left" >"$W/$log"; echo "$log: not run" >>"$W/codes"; return; fi
  timeout $((limit < left ? limit : left)) "$@" >"$W/$log" 2>&1
  echo "$log: exit $? after $((SECONDS - from)) s" >>"$W/codes"
}
at() { local tree=$1; shift; (cd "$W/$tree" && CARGO_TARGET_DIR="$W/target-$tree" "$@"); }
export -f at; export W

for pair in "red $RED" "fix $FIX"; do
  read -r tree sha <<<"$pair"
  git -C "$REPO" worktree add --detach "$W/$tree" "$sha" >/dev/null 2>&1
  got=$(git -C "$W/$tree" rev-parse HEAD 2>/dev/null)
  if [[ $got != "$sha" ]]; then echo "WRONG CHECKOUT $tree: wanted $sha, got ${got:-nothing}"; exit 2; fi
done

T='cargo test -p ifc-lite-processing --test touching_cavities_14976'
step 25 red.build bash -c "at red $T --no-run"
step 20 red.test bash -c "at red $T -- --nocapture -Zunstable-options --report-time"
step 25 fix.build bash -c "at fix $T --no-run"
step 20 fix.test bash -c "at fix $T -- --nocapture -Zunstable-options --report-time"
step 15 fix.unit bash -c "at fix cargo test -p ifc-lite-geometry --lib -- router:: rect_fast program::openings"

# Existing integration tests on openings and voids, by file name.
tests_of() {
  (cd "$W/fix/rust/$1/tests" && ls *.rs) | sed 's/\.rs$//' |
    grep -E 'void|opening|recess|pocket|slab|window|niche|rect_|wall|engulf|098|3353|3977|5313|5362|6940|7292|964|ratchet|mesh_determinism|volume_gate|geometry_closure' |
    grep -v touching_cavities | sed 's/^/--test /' | tr '\n' ' '
}
export RUST_TEST_THREADS=4
step 40 fix.geometry bash -c "at fix cargo test --no-fail-fast -p ifc-lite-geometry $(tests_of geometry)"
step 40 fix.processing bash -c "at fix cargo test --no-fail-fast -p ifc-lite-processing $(tests_of processing)"
step 15 fix.clippy bash -c "at fix cargo clippy -p ifc-lite-geometry -p ifc-lite-processing --all-targets -- -D warnings"

# Failed existing tests: were they red before the fix as well?
failed() { grep -hE '^test .* FAILED$' "$@" 2>/dev/null | awk '{print $2}' | sort -u; }
OLD=$(failed "$W/fix.unit" "$W/fix.geometry" "$W/fix.processing" | head -12)
for name in $OLD; do
  crate=geometry; grep -q "^test $name .*FAILED" "$W/fix.processing" && crate=processing
  target=$(awk -v n="$name" '/^ +Running / {t=$0} $1=="test" && $2==n && /FAILED$/ {print t; exit}' "$W/fix.unit" "$W/fix.$crate" |
    sed -nE 's#^ +Running tests/([A-Za-z0-9_]+)\.rs .*#\1#p')
  where=${target:+--test $target}
  step 8 "red.$name" bash -c "at red cargo test -p ifc-lite-$crate ${where:---lib} -- --exact $name"
done

summary() {
  echo "== #14976, commit 1 $RED, commit 2 $FIX"
  grep -h -m4 -A6 -E '^error' "$W"/{red,fix}.build "$W"/fix.{unit,geometry,processing,clippy} 2>/dev/null | cut -c1-200 | head -30
  echo "== geometry crate built"
  for t in red fix; do grep -h 'Compiling ifc-lite-geometry v' "$W/$t.build" | sed "s#$W/##;s/^ */$t: /"; done
  echo "== steps"; sed 's/exit 124/TIMED OUT/' "$W/codes"
  echo "== rows: expected | commit 1 | commit 2 (volume, failures/open edges, boxes cut by grid/too many)"
  python3 - "$W/red.test" "$W/fix.test" <<'PY'
import re, sys
row = re.compile(r'ROW (.*): expected ([\d.]+) m3, got ([\d.]+) m3, (\d+) failures, (\d+) open edges, grid cut of (\d+) boxes, (\d+) times')
runs = [{m[1]: m for m in row.finditer(open(p, errors='replace').read())} for p in sys.argv[1:]]
def cell(m): return f'{m[3]} {m[4]}/{m[5]} {m[6]}/{m[7]}' if m else 'no row'
for name in dict.fromkeys([*runs[0], *runs[1]]):
    one, two = (r.get(name) for r in runs)
    print(f'{name}: {(one or two)[2]} | {cell(one)} | {cell(two)}')
PY
  for t in red fix; do
    echo "== new tests on $t"
    grep -hoE '^test .*(ok|FAILED)( <[^>]*>)?$|^test result.*' "$W/$t.test" | sed 's/^test //' | cut -c1-110
    grep -h 'panicked at' "$W/$t.test" | grep -v 'touching_cavities_14976.rs' | head -3
  done
  echo "== existing tests on commit 2"
  for f in unit geometry processing; do
    awk -v f=$f '/^test result/ {gsub(";",""); p+=$4; x+=$6; i+=$8} END {printf "%s: %d passed, %d failed, %d ignored\n", f, p, x, i}' "$W/fix.$f"
  done
  for name in $OLD; do
    if grep -q '1 passed' "$W/red.$name"; then b=green; elif grep -q '1 failed' "$W/red.$name"; then b=red; else b=unknown; fi
    echo "FAILED $name (on commit 1: $b)"
    grep -h -A4 "$name' .*panicked" "$W"/fix.{unit,geometry,processing} | tail -n +2 | head -3 | cut -c1-160
  done
  echo "skips: $(cat "$W"/fix.{unit,geometry,processing} | grep -ciE '\bskip(ping|ped)?\b') lines"
}
summary >"$W/summary"; head -c 4450 "$W/summary"
for t in red fix; do git -C "$REPO" worktree remove --force "$W/$t" >/dev/null 2>&1; done
rm -rf "$W"/target-*
