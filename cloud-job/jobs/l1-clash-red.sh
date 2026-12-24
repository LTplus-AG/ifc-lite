# Red proof for the clash commit 962839acfc (#14803, #14840, #14887, #14894, #14902): its tests with and without the fixes.
. "$HERE/jobs/l1-lib.sh"
B=4ac5bb01bda6775d398ff47dfcc04359cc479e68; git cat-file -e $B^{commit} 2>/dev/null || git fetch -q origin $B || echo "RC STOPPED: main commit not found"
T=$(git diff --name-only $B HEAD -- apps/viewer/src | grep '\.test\.' | sed 's#^apps/viewer/##')
renderer() { (cd packages/renderer && pnpm run test) > /tmp/$1.log 2>&1; local rc=$?; echo "RC $1 exit=$rc $(sed -E "s/$(printf '\033')\[[0-9;]*m//g" /tmp/$1.log | grep -aE '^(#|.) (tests|pass|fail|skipped) [0-9]' | tr -s ' \n' ' ')"
  [ $rc = 0 ] || sed -E "s/$(printf '\033')\[[0-9;]*m//g" /tmp/$1.log | grep -aE '^ *(not ok|✖) |AssertionError' | awk '!s[$0]++' | head -6 | cut -c1-180 | sed 's/^ */RC     /'; }
each fixed $T; renderer rendererfixed
# Every changed source file as on main; new files and the tests stay
git checkout -q $B -- $(git diff --name-only --diff-filter=M $B HEAD -- apps/viewer/src | grep -v '\.test\.') && each oldsource $T
git checkout -q HEAD -- apps
git checkout -q $B -- packages/renderer/src/scene-instance-layer.ts packages/renderer/src/scene-model-translation.ts && renderer rendererold
git checkout -q HEAD -- packages; echo "RC changed files left: $(git status --short | wc -l)"
