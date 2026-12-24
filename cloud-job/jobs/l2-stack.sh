# After the checks, in ~/job/repo: the tests touched by #14624 + #14748, then the same tests with the source from before
export PATH="$HOME/job/tools/node_modules/.bin:$PATH" TMPDIR=$HOME/job/tmp/ TURBO_TELEMETRY_DISABLED=1; cd "$HOME/job/repo" || exit 1
J=$(cd "$(dirname "$0")" && pwd); . "$J/l2-lib.sh"; B=07e45d1a4bf43aea67df426b06a6407bdad7e628; T=22de137649d1b641e21f1e4b8a1f92c21069e94c
for c in $B $T; do git cat-file -e $c 2>/dev/null || git fetch -q origin $c; done
echo "HEAD tree $(git rev-parse 'HEAD^{tree}'), tree of $T $(git rev-parse "$T^{tree}")"
FE=$(touched $B $T export); FP=$(touched $B $T parser)
if [ "${1:-}" != red ]; then
part touched-export "pnpm --filter @ifc-lite/export exec vitest run $FE" & part touched-parser "pnpm --filter @ifc-lite/parser exec vitest run $FP" & wait
V=$(git diff --name-only --diff-filter=d $B $T -- apps/viewer | grep -E '\.test\.tsx?$' | sed 's#apps/viewer/##' | tr '\n' ' ')
part touched-viewer "cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap $V"
fi
OLD=$(git diff --name-only --diff-filter=M $B $T -- 'packages/export/src/*.ts' 'packages/parser/src/*.ts' | grep -v '\.test\.ts$')
git checkout -q $B -- $OLD; echo "source from before: $(echo "$OLD" | wc -l) files"
part red-parser "pnpm --filter @ifc-lite/parser exec vitest run $FP" red
part red-build "pnpm --filter @ifc-lite/parser run build"
part red-export "pnpm --filter @ifc-lite/export exec vitest run $FE" red
git checkout -q HEAD -- $OLD; show; echo "tracked changes: $(git status --short | wc -l)"
