# #14672 + #14755 with the commits below them (#14635, #14624, #14748): types, lint, the tests touched since main, and the new tests without the fix
. "$(dirname "$0")/l2-lib.sh"; M=4ac5bb01bda6775d398ff47dfcc04359cc479e68
git cat-file -e $M 2>/dev/null || git fetch -q origin $M
for p in export create parser mcp sandbox sdk; do f=$(touched $M HEAD $p); [ -z "$f" ] || part touched-$p "pnpm --filter @ifc-lite/$p exec vitest run $f" & done
part mutations "pnpm --filter @ifc-lite/mutations exec vitest run" &
wait
V=$(git diff --name-only --diff-filter=d $M HEAD -- apps/viewer | grep -E '\.test\.tsx?$' | sed 's#apps/viewer/##' | tr '\n' ' ')
part touched-viewer "cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap $V" &
part lint "pnpm lint" & part api-surface "node scripts/check-api-surface.mjs" &
wait
part types "pnpm typecheck"
# The new tests against the source before the last commit: these have to fail.
git worktree add -q --detach $H/before HEAD && ( cd $H/before && git checkout -q HEAD~1 -- $(git diff --name-only HEAD~1 HEAD -- 'packages/*/src/*.ts' | grep -v '\.test\.ts$') )
for d in $(git ls-files 'packages/*/package.json' package.json | xargs -n1 dirname); do [ ! -d $d/node_modules ] || ln -s "$PWD/$d/node_modules" "$H/before/$d/node_modules"; done
part red-mutations "cd $H/before/packages/mutations && ./node_modules/.bin/vitest run src/undone-quantity-unit.test.ts" red
git checkout -q HEAD~1 -- packages/mutations/src
part red-export "pnpm --filter @ifc-lite/mutations run build && pnpm --filter @ifc-lite/export exec vitest run src/undone-quantity-unit.test.ts" red
git checkout -q HEAD -- packages/mutations/src
show
