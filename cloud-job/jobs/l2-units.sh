# #14672 + #14755 with the commits below them (#14635, #14624, #14748): types, lint, the tests touched since main, and the new tests without the fix
. "$(dirname "$0")/l2-lib.sh"; M=4ac5bb01bda6775d398ff47dfcc04359cc479e68
B=22de137649d1b641e21f1e4b8a1f92c21069e94c; U=78c958e66198ce8625e77cf2660464403ba0506c # before #14672, before #14755
git cat-file -e $M 2>/dev/null || git fetch -q origin $M
if [ "${1:-}" != red ]; then
for p in export create parser mcp sandbox sdk; do f=$(touched $M HEAD $p); [ -z "$f" ] || part touched-$p "pnpm --filter @ifc-lite/$p exec vitest run $f" & done
part mutations "pnpm --filter @ifc-lite/mutations exec vitest run" &
wait
V=$(git diff --name-only --diff-filter=d $M HEAD -- apps/viewer | grep -E '\.test\.tsx?$' | sed 's#apps/viewer/##' | tr '\n' ' ')
part touched-viewer "cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap $V" &
part lint "pnpm lint" & part api-surface "node scripts/check-api-surface.mjs" &
wait
part types "pnpm typecheck"
fi
# The new tests against the source from before each issue: these have to fail.
for c in $B $U; do git cat-file -e $c 2>/dev/null || git fetch -q origin $c; done
git worktree add -q --detach $H/before HEAD && ( cd $H/before && git checkout -q $U -- $(git diff --name-only --diff-filter=M $U HEAD -- packages/mutations/src | grep -v '\.test\.ts$') )
for d in $(git ls-files 'packages/*/package.json' package.json | xargs -n1 dirname); do [ ! -d $d/node_modules ] || ln -s "$PWD/$d/node_modules" "$H/before/$d/node_modules"; done
part red-mutations "cd $H/before/packages/mutations && ./node_modules/.bin/vitest run src/undone-quantity-unit.test.ts" red
git checkout -q $U -- packages/mutations/src
part red-export "pnpm --filter @ifc-lite/mutations run build && pnpm --filter @ifc-lite/export exec vitest run src/undone-quantity-unit.test.ts" red
git checkout -q HEAD -- packages/mutations/src
# Copies that pass on only the unit an edit named, as before #14672: the two tests of the copies have to fail.
C=packages/create/src/in-store
sed -i 's/units\.quantity(set, q)/q.unit/' $C/roof-plane-copy.ts; sed -i 's/unit: quantityUnits\[i\] ?? undefined/unit: quantity.unit/' $C/edit/metadata-clone-effective.ts
echo "RESULT copies changed: $(git diff --name-only -- $C | wc -l) of 2 files"
part red-create "pnpm --filter @ifc-lite/mutations run build && pnpm --filter @ifc-lite/create exec vitest run src/in-store/roof-plane-quantities.e2e.test.ts src/in-store/copy-keeps-units.test.ts" red
git checkout -q HEAD -- $C
git checkout -q $B -- $(git diff --name-only --diff-filter=M $B HEAD -- packages/export/src | grep -v '\.test\.ts$')
part red-export-units "pnpm --filter @ifc-lite/export exec vitest run src/named-unit-export.test.ts src/quantity-set-edits.test.ts" red
git checkout -q HEAD -- packages/export/src
show
