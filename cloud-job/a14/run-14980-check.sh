#!/usr/bin/env bash
# #14980, never merged: green, red, ray count, trial merge, then clippy and the
# suites of the fix. Prints under 4,500 characters.
set -u
FIX=3d0f9fe6faf6fc0226674034bdf944f59507d9b3
BASE=808ff141012b84cfc94da216e2912c84f130d6a3
SLABS=3de75429a51315aec808fb8695e2c356ddbb3514
JOBS=${JOBS:-4}; LIMIT=${LIMIT:-4800}; START=$SECONDS
W=${W:-$HOME/cmp}; T=$W/tree-14980-check; L=$W/logs; mkdir -p "$L"
left() { local s=$((LIMIT - SECONDS + START)); echo $((s > 1 ? s : 1)); }
say() { echo "[$((SECONDS - START)) s] $*"; }
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0
git worktree add -q --detach "$T" "$FIX" 1>&2 || { echo "no tree at $FIX"; exit 2; }
cd "$T" || exit 2
VOIDS=rust/geometry/src/router/voids
GEO="-p ifc-lite-geometry"; PRO="-p ifc-lite-processing"
timeout 600 node scripts/fixtures/fetch-fixtures.mjs >"$L/fixtures.log" 2>&1; say "fixtures exit $?"

# results <log>: failed tests with the first line each one printed.
results() {
  {
    grep -E '^test result|^error(\[|:)|could not compile' "$1" | cut -c1-130 | head -4
    grep -oE '^test .* \.\.\. FAILED' "$1" | cut -c6-110 | head -12
    grep -E ', turned by .*: volume' "$1" | cut -c1-190 | head -"${2:-4}"
  } | head -c "${3:-450}"; echo
}
issue_test() { timeout "$(left)" cargo test -j "$JOBS" $PRO --test pocket_depth_14980 -- --test-threads=4 "$@"; }

say "GREEN $FIX"
issue_test --include-ignored >"$L/green.log" 2>&1; results "$L/green.log" 8 1000

# Count the casts of the void code: one line for each point asked with two rays.
cat >"$L/count.py" <<'PY'
import re
p = "rust/geometry/src/router/voids/parity.rs"
s = open(p).read()
a = "    let a = parity_along(mesh, point, PARITY_DIR_A);\n    let b = parity_along(mesh, point, PARITY_DIR_B);\n"
assert s.count(a) == 1
open(p, "w").write(s.replace(a, '    if std::env::var_os("COUNT").is_some() { eprintln!("CAST {}", mesh.indices.len() / 3); }\n' + a))
p = "rust/geometry/src/router/voids/synthesis/exit_cap.rs"
s = open(p).read()
a = "    let far_field = qualified && any_vertex_is_large(host);\n"
assert s.count(a) == 1
open(p, "w").write(s.replace(a, '    if qualified && std::env::var_os("COUNT").is_some() { eprintln!("ASKED"); }\n' + a))
p = "rust/processing/tests/pocket_depth_14980.rs"
open(p, "a").write('''
#[test]
fn count() {
    let Ok(path) = std::env::var("COUNT") else { return };
    let bytes = std::fs::read(path).unwrap();
    let out = ifc_lite_processing::process(&bytes, &ifc_lite_processing::ProcessingRequest::full_pass(), &mut ());
    eprintln!("MESHES {}", out.meshes.len());
}
''')
PY
count() { # label
  for m in rust/processing/tests/fixtures/issue_8190_slab_12381.ifc tests/models/ara3d/AC20-FZK-Haus.ifc \
    tests/models/ara3d/ISSUE_129_N1540_17_EXE_MOD_448200_02_09_11SMC_IGC_V17.ifc $(ls tests/models/ara3d/ISSUE_053*.ifc 2>/dev/null | head -1); do
    [ -s "$m" ] || { echo "no $m" | cut -c1-90; continue; }
    COUNT=$PWD/$m timeout 300 cargo test -j "$JOBS" $PRO --test pocket_depth_14980 -- --exact count --nocapture >"$L/count.log" 2>&1
    awk -v l="$1" -v m="$(basename "$m" | cut -c1-22)" '/CAST/{c++;t+=$NF} /ASKED/{q++} /MESHES/{d=1} END{printf "rays %s %s: %d cutters asked, %d points, %.1f M ray-triangle pairs%s\n",l,m,q,c,2*t/1e6,d?"":" (did not finish)"}' "$L/count.log"
  done
}
say "RED: engine source of main, tests of the fix"
git checkout -q "$BASE" -- rust/geometry/src && git rm -q --cached "$VOIDS/synthesis/exit_cap_footprint.rs" && rm -f "$VOIDS/synthesis/exit_cap_footprint.rs"
issue_test >"$L/red.log" 2>&1; results "$L/red.log" 5 900
python3 "$L/count.py" && count main
git reset -q --hard "$FIX"; python3 "$L/count.py" && count fix; git reset -q --hard "$FIX"

say "MERGE with $SLABS"
git cat-file -e "$SLABS^{commit}" 2>/dev/null || git fetch -q origin "$SLABS"
if git -c user.name=trial -c user.email=trial@example.invalid merge -q --no-commit --no-ff "$SLABS" >"$L/merge.txt" 2>&1; then
  issue_test >"$L/merged.log" 2>&1; results "$L/merged.log" 4
  timeout "$(left)" cargo test -j "$JOBS" $PRO --no-fail-fast --test duplicate_opening_14136 --test enclosed_slab_opening_14136 --test enclosed_slab_shafts_14136 >"$L/merged2.log" 2>&1; results "$L/merged2.log" 2
  timeout "$(left)" cargo test -j "$JOBS" $GEO --lib router::voids >"$L/merged3.log" 2>&1; results "$L/merged3.log" 2
else head -c 400 "$L/merge.txt"; git diff --name-only --diff-filter=U | head; fi
git merge --abort 2>/dev/null; git reset -q --hard "$FIX"

say "CLIPPY"
timeout "$(left)" cargo clippy -j "$JOBS" $GEO $PRO --all-targets -- -D warnings >"$L/clippy.log" 2>&1; echo "clippy exit $?"
grep -E '^error' -A4 "$L/clippy.log" | cut -c1-140 | head -8
say "SUITES of the fix"
timeout "$(left)" cargo test -j "$JOBS" $GEO $PRO --no-fail-fast >"$L/suites.log" 2>&1; echo "suites exit $? (124 is the time limit)"
echo "$(grep -c '^test result' "$L/suites.log") binaries, $(grep -c '^test .* ok$' "$L/suites.log") passed, failed:"
grep -oE '^test .* \.\.\. FAILED' "$L/suites.log" | cut -c6-110 | head -12
say "end"
