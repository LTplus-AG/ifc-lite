#!/usr/bin/env bash
# #14976, rows at 33 degrees: where they go wrong, the smallest file, and which
# switch or commit makes it right. Run it with probe33.rs,
# recess.ifc and opening.ifc beside it.
# 4 cores, 16 GB, at most 85 minutes. Only the summary at the end is needed.
set -u
MAIN=5ebe425c8837581cba7657d207e1b3b4f7daf683
BEFORE=499df2b63ff11b079fd2b0c035e7ca4ff83e781b
A=83329a4518201cad53f7a8387c2c152343afb1dd
B=2ed274dff555bb330d1128914af47b1f76b6afad
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(git rev-parse --show-toplevel) || exit 2
END=$((SECONDS + 85 * 60)); W=$(mktemp -d)
export CARGO_BUILD_JOBS=4 CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=2 CARGO_TERM_COLOR=never

# ask <minutes> <tree> <log> [VAR=value ...]
ask() {
  local limit=$(($1 * 60)) tree=$2 log=$3 left=$((END - SECONDS)) from=$SECONDS; shift 3
  if ((left < 60)); then echo "$log: not run" >>"$W/codes"; return; fi
  (cd "$W/$tree" && env "$@" CARGO_TARGET_DIR="$W/target-$tree" timeout $((limit < left ? limit : left)) \
    cargo test -p ifc-lite-processing --features opening-perf-trace --test probe33 -- --nocapture) >"$W/$log" 2>&1
  echo "$log: exit $? after $((SECONDS - from)) s" >>"$W/codes"
}
for pair in "main $MAIN" "before $BEFORE" "A $A" "B $B"; do
  read -r tree sha <<<"$pair"
  git -C "$REPO" worktree add --detach "$W/$tree" "$sha" >/dev/null 2>&1
  got=$(git -C "$W/$tree" rev-parse HEAD 2>/dev/null)
  if [[ $got != "$sha" ]]; then echo "WRONG CHECKOUT $tree: wanted $sha, got ${got:-nothing}"; exit 2; fi
  cp "$HERE/probe33.rs" "$W/$tree/rust/processing/tests/probe33.rs"
done

ask 55 main main.find MINUTES=30
ASK=$(sed -n 's/^.*ASK //p' "$W/main.find" | tail -1)
if [[ -n $ASK ]]; then
  for switch in IFC_LITE_VOID_UNION=0 IFC_LITE_PRISM_CUT=0 IFC_LITE_CSG_BUDGET=50000000 IFC_LITE_CSG_ELEMENT_BUDGET=50000000; do
    ask 5 main "main.$switch" ASK="$ASK" "$switch"
  done
  ask 20 A A.ask ASK="$ASK"
fi
# The recess in a wall: with the fix, and before it.
FILES="$HERE/recess.ifc,$HERE/opening.ifc"
ask 5 main main.recess FILES="$FILES"
ask 15 before before.recess FILES="$FILES"
[[ -n $ASK ]] && ask 20 B B.ask ASK="$ASK"
{
  echo "== #14976 at 33 degrees on $MAIN; A = 3de75429a5 merged, B = c9e75e3bcc merged"
  grep -h -m5 -A6 '^error' "$W"/*.find "$W"/*.ask 2>/dev/null | cut -c1-200 | head -24
  cat "$W/codes"
  grep -ho 'P .*\|ASK .*' "$W/main.find" | cut -c1-620
  for log in "$W"/main.IFC* "$W"/*.ask "$W"/*.recess; do
    [ -f "$log" ] && echo "== ${log##*/}" && grep -ho 'P [a-z].*' "$log" | cut -c1-200
  done
} >"$W/summary"
head -c 7000 "$W/summary"
for t in main before A B; do git -C "$REPO" worktree remove --force "$W/$t" >/dev/null 2>&1; done
rm -rf "$W"/target-*
