#!/usr/bin/env bash
# #14976: the fix merged with 3de75429a5 (A) and with c9e75e3bcc (B). Volume
# tests of #14976, the other branch's own tests and the unit tests of the cut.
# Usage: bash run-14976-merges.sh   (inside a clone that has both merge commits)
# 4 cores, 16 GB, at most 85 minutes. Only the summary at the end is needed.
set -u
A=83329a4518201cad53f7a8387c2c152343afb1dd
B=2ed274dff555bb330d1128914af47b1f76b6afad
END=$((SECONDS + 85 * 60))
REPO=$(git rev-parse --show-toplevel) || exit 2
W=$(mktemp -d)
export W CARGO_BUILD_JOBS=4 RUST_TEST_THREADS=4 CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_TERM_COLOR=never

step() {
  local limit=$(($1 * 60)) log=$2 left=$((END - SECONDS)) from=$SECONDS; shift 2
  if ((left < 60)); then echo "NOT RUN, no time left" >"$W/$log"; echo "$log: not run" >>"$W/codes"; return; fi
  timeout $((limit < left ? limit : left)) "$@" >"$W/$log" 2>&1
  echo "$log: exit $? after $((SECONDS - from)) s" >>"$W/codes"
}
at() { local tree=$1; shift; (cd "$W/$tree" && CARGO_TARGET_DIR="$W/target-$tree" "$@"); }
export -f at

for pair in "A $A" "B $B"; do
  read -r tree sha <<<"$pair"
  git -C "$REPO" worktree add --detach "$W/$tree" "$sha" >/dev/null 2>&1
  got=$(git -C "$W/$tree" rev-parse HEAD 2>/dev/null)
  if [[ $got != "$sha" ]]; then echo "WRONG CHECKOUT $tree: wanted $sha, got ${got:-nothing}"; exit 2; fi
done

T='cargo test -p ifc-lite-processing --test touching_cavities_14976'
for tree in A B; do
  step 22 $tree.build bash -c "at $tree $T --no-run"
  step 12 $tree.test bash -c "at $tree $T -- --nocapture -Zunstable-options --report-time"
done
step 12 A.own bash -c "at A cargo test --no-fail-fast -p ifc-lite-processing --test duplicate_opening_14136 --test enclosed_slab_opening_14136 --test enclosed_slab_shafts_14136"
step 12 B.own bash -c "at B cargo test --no-fail-fast -p ifc-lite-geometry --test issue_14569_turned_wall_openings --test issue_14697_touching_openings_sheet --test issue_14698_consolidation_keeps_cut_closed"
for tree in A B; do step 12 $tree.unit bash -c "at $tree cargo test -p ifc-lite-geometry --lib -- router::voids"; done

summary() {
  echo "== #14976 merged with A 3de75429a5 ($A) and B c9e75e3bcc ($B)"
  for t in A B; do
    grep -h -m5 -A4 -E '^error' "$W/$t.build" "$W/$t.own" "$W/$t.unit" | cut -c1-180 | head -20 | sed "s/^/$t: /"
    grep -h 'Compiling ifc-lite-geometry v' "$W/$t.build" | sed "s#$W/##;s/^ */$t: /"
  done
  echo "== steps"; sed 's/exit 124/TIMED OUT/' "$W/codes"
  echo "== rows: expected | A | B (volume, failures/open edges, boxes cut by grid/too many)"
  python3 - "$W/A.test" "$W/B.test" <<'PY'
import re, sys
row = re.compile(r'ROW (.*): expected ([\d.]+) m3, got ([\d.]+) m3, (\d+) failures, (\d+) open edges, grid cut of (\d+) boxes, (\d+) times')
runs = [{m[1]: m for m in row.finditer(open(p, errors='replace').read())} for p in sys.argv[1:]]
def cell(m): return f'{m[3]} {m[4]}/{m[5]} {m[6]}/{m[7]}' if m else 'no row'
for name in dict.fromkeys([*runs[0], *runs[1]]):
    one, two = (r.get(name) for r in runs)
    print(f'{name}: {(one or two)[2]} | {cell(one)} | {cell(two)}')
PY
  for t in A B; do for f in test own unit; do
    awk -v f=$t.$f '/^test result/ {gsub(";",""); p+=$4; x+=$6; i+=$8} END {printf "%s: %d passed, %d failed, %d ignored\n", f, p, x, i}' "$W/$t.$f"
    grep -hE '^test .*FAILED' "$W/$t.$f" | cut -c1-120 | head -8
  done; done
}
summary >"$W/summary"; head -c 4450 "$W/summary"
for t in A B; do git -C "$REPO" worktree remove --force "$W/$t" >/dev/null 2>&1; done
rm -rf "$W"/target-*
