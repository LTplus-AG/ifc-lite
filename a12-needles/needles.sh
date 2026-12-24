#!/bin/bash
# needles.sh: main against three states of the needle fix, own origins first, then world, then the four review cases. Results: part-01.txt and on, at most 1,500 characters each.
H=$(cd "$(dirname "$0")" && pwd); r=0; O=$A12/parts; rm -rf "$O"; mkdir -p "$O"
B=1f5e9ddd370e6e4286c8c94240bc2e6f5b642a1e; V=(base=bddadb93f62fa7d618b2f1e068f53af290e5cfc9 now=7ee3f79201e96862f69fc85d7894ce416adeabb3 early=$B late=31750b3c19cd70a6e9808d79362acdfc52d5ffb4)
PAIR=first bash "$H/run.sh" 0 1 1 "${V[@]}" || r=1; cp "$A12/meshes-out/all.txt" "$A12/own.txt"
PAIR=first KEEP=1 bash "$H/run.sh" 0 1 0 "${V[@]}" || r=1; cp "$A12/meshes-out/all.txt" "$A12/world.txt"
cd "$A12/meshes/src" || exit 4
export CARGO_TERM_COLOR=never CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_DEBUG=0; f=rust/geometry/src/csg/consolidate/conform/needle_gaps_tests.rs
for v in "${V[@]:1}"; do s=${v#*=}; git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s"; git checkout -q -f --detach "$s" && git show "$B:$f" > "$f"
  cargo test --locked -p ifc-lite-geometry --lib --no-fail-fast -- --show-output needle_gaps consolidate mesh:: degenerate > $A12/a.log 2>&1
  echo "RESULT ${v%%=*} $(grep -a '^test result' $A12/a.log | head -1)"; grep -aE '^CASE|^test .*FAILED|^error|open edges without|panicked' $A12/a.log | sort -u | cut -c1-190 | sed 's/^/RESULT /' | head -24; git checkout -q -f .; done | tee "$A12/cases.txt"
{ cat "$A12/cases.txt"; echo "== OWN ORIGINS"; grep -v '^RESULT  SHAPE' "$A12/own.txt" | grep '^RESULT'; echo "== WORLD"; grep -v '^RESULT  SHAPE' "$A12/world.txt" | grep '^RESULT'; echo "== LIST OWN"; cat "$A12/list-1.txt"; echo "== LIST WORLD"; cat "$A12/list-0.txt"; } |
  awk -v o="$O" 'BEGIN{i=1} {if(n+length($0)+1>1500){i++;n=0} n+=length($0)+1; f=sprintf("%s/part-%02d.txt",o,i); print > f}'
ls "$O" | wc -l; exit $r
