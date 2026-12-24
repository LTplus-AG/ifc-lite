# Both issues in one run: first #14932 on the checked-out commit, then the #14726 tests on their own commit (same main).
# Start it through a5-full.sh, which keeps the whole output.
D=$(cd "$(dirname "$0")" && pwd); P=e135ebb91e5bf8d7976d6e7654753085d6167616
bash "$D/a5-14932.sh"; a=$?; echo "RESULT part 14932 exit=$a"
git checkout -q -- . && git clean -fdq apps/viewer/src packages/*/src
git cat-file -e $P^{commit} 2>/dev/null || git fetch -q --depth=1 origin $P
git checkout -q --detach $P && [ "$(git rev-parse HEAD)" = $P ] || { echo "RESULT part 14726 NOT RUN: checkout failed"; exit 1; }
# The packages were built from M1's base; main differs from it in the geometry package only.
echo "RESULT geometry rebuilt $(pnpm exec turbo run build --filter=@ifc-lite/geometry --output-logs=errors-only > "$TMPDIR/geo.log" 2>&1; echo exit=$?)"
echo "RESULT part 14726 on $(git rev-parse HEAD), changed files $(git status --short | wc -l)"
bash "$D/a5-14726.sh"; echo "RESULT part 14726 exit=$?"
exit $a
