#!/bin/bash
# l5-area.sh <main commit>: types and every test file this branch touches; then the same tests with main's version of the
# changed code (files the branch adds stay), where the tests of a fix must be red. LIST=1 only prints the files.
M=$1; H=$(cd "$(dirname "$0")" && pwd); bad=0
git cat-file -e "$M^{commit}" 2>/dev/null || git fetch -q origin "$M" || { echo "RC MAIN NOT FETCHED"; exit 1; }
ch() { git diff --name-only --diff-filter="$1" "$M" "${TIP:-HEAD}"; }
T='\.test\.(ts|tsx|mjs)$'
VT=$(ch AM | grep -E "^apps/viewer/src/.*$T" | sed 's|^apps/viewer/||'); PT=$(ch AM | grep -E "^packages/.*$T"); ST=$(ch AM | grep -E "^scripts/.*$T")
CODE=$(ch M | grep -E '^(apps/viewer/src|packages/[^/]+/src|scripts)/.*\.(ts|tsx|mjs|json)$' | grep -vE "$T|^apps/viewer/src/test/|api-surface")
if [ -n "$LIST" ]; then echo "VIEWER"; echo "$VT"; echo "PACKAGES"; echo "$PT"; echo "SCRIPTS"; echo "$ST"; echo "CODE"; echo "$CODE"; exit 0; fi
pk() { for p in $(echo "$PT" | cut -d/ -f2 | sort -u); do
    (cd "packages/$p" && npx vitest run $(echo "$PT" | grep "^packages/$p/" | sed "s|^packages/$p/||")) > "$TMPDIR/v" 2>&1; r=$?; [ $r = 0 ] || all=1
    sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$TMPDIR/v" > "$TMPDIR/v2"; echo "RC $r package $p $(grep -aE '^ *Tests ' "$TMPDIR/v2" | tr -s ' ')"; [ $r = 0 ] || grep -aE '^ *(FAIL|×)|AssertionError' "$TMPDIR/v2" | awk '!s[$0]++' | head -12 | sed 's/^/RC   /'; done
  for f in $ST; do node --test --test-reporter=tap "$f" > "$TMPDIR/s" 2>&1; r=$?; [ $r = 0 ] || all=1; echo "RC $r $f $(grep -aE '^# (tests|pass|fail|skipped) ' "$TMPDIR/s" | tr -d '#\n')"; done; }
pnpm --filter @ifc-lite/viewer typecheck > "$TMPDIR/ty" 2>&1; r=$?; echo "RC $r viewer types"; [ $r = 0 ] || { bad=1; grep 'error TS' "$TMPDIR/ty" | head -20 | sed 's/^/RC /'; }
for d in apps/viewer $(echo "$PT" | cut -d/ -f1,2 | sort -u); do (cd "$d" && node ../../scripts/typecheck-tests.mjs) > "$TMPDIR/tt" 2>&1; r=$?; echo "RC $r test types $d"; [ $r = 0 ] || { bad=1; grep -E 'error|TS[0-9]' "$TMPDIR/tt" | head -20 | sed 's/^/RC /'; }; done
echo "RC ==== with the fix: all green expected"; all=0; pk; [ $all = 0 ] || bad=1; bash "$H/l5-tests.sh" $VT || bad=1
echo "RC ==== with main's code: red expected"; git checkout -q "$M" -- $CODE || { echo "RC CHECKOUT FAILED"; bad=1; }
echo "RC files set back: $(echo "$CODE" | grep -c .)"; pk; BRIEF=1 bash "$H/l5-tests.sh" $VT
git checkout -q HEAD -- .; exit $bad
