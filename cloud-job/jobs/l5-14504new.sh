#!/bin/bash
# #14504 after the review: types and tests with the fixes; then the new tests on the code before them
H=$(cd "$(dirname "$0")" && pwd); OLD=987abe7ac7a344859dcb776e02bf1c25972c823d
git cat-file -e "$OLD^{commit}" 2>/dev/null || git fetch -q origin "$OLD"
printf '%s\n' "pnpm --filter @ifc-lite/viewer typecheck" "cd apps/viewer && node ../../scripts/typecheck-tests.mjs" "cd packages/parser && npx tsc --noEmit" "cd packages/parser && node ../../scripts/typecheck-tests.mjs" "cd packages/parser && npx vitest run" "node scripts/check-api-surface.mjs" "node scripts/check-raw-entity-enumeration.mjs" "node scripts/check-federation-id-math.mjs" "node scripts/check-ts-escape-hatches.mjs" "node scripts/check-source-text-assertions.mjs" > "$TMPDIR/cmds"
echo "RC ==== 1 with the fixes: all green expected"; bash "$H/l5-cmds.sh" "$TMPDIR/cmds" 2
V=$(cd apps/viewer && ls src/components/viewer/HierarchyPanel*.test.tsx src/components/viewer/hierarchy/*.test.ts*); PAR=4 bash "$H/l5-tests.sh" $V > "$TMPDIR/v" 2>&1
awk '/^RC [0-9]+ .*tests [0-9]+ pass/{F++; if($2!=0){r++; print}; for(i=4;i<NF;i++){if($i=="tests")T+=$(i+1); if($i=="fail")B+=$(i+1)}; next} /^RC MISSING/{print} END{printf "RC SUM hierarchy: files %d, red %d; tests %d, red %d\n",F,r,T,B}' "$TMPDIR/v"; grep -a '^RC RED' -A9 "$TMPDIR/v"; grep -a 'HierarchyPanel.classifications\|classificationTreeBuilder' "$TMPDIR/v"
echo "RC ==== 2 new tests on the code before the fixes: 3 red expected in the parser, 1 in the viewer"
cp -a apps/viewer apps/viewer-old; cp -a packages/parser packages/parser-old
for f in revealGlobalId.ts classificationTreeBuilder.ts types.ts; do git show "$OLD:apps/viewer/src/components/viewer/hierarchy/$f" > "apps/viewer-old/src/components/viewer/hierarchy/$f"; done
for f in classification-resolver.ts classification-usage-tree.ts; do git show "$OLD:packages/parser/src/$f" > "packages/parser-old/src/$f"; done
(cd packages/parser-old && npx vitest run src/classification-usage-tree.test.ts) > "$TMPDIR/p" 2>&1; echo "RC exit $? parser"; sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$TMPDIR/p" | grep -aE '^ *(FAIL|Tests )' | awk '!s[$0]++' | cut -c1-230 | sed 's/^/RC   /'
VD=apps/viewer-old PAR=1 bash "$H/l5-tests.sh" src/components/viewer/HierarchyPanel.classifications.test.tsx
rm -rf apps/viewer-old packages/parser-old; exit 0
