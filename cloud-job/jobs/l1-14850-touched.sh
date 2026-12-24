# Tests of the touched area of 684e952f6d (#14850, #14813), then the red proof of its new tests.
. "$HERE/jobs/l1-lib.sh"
P=962839acfc1075a71f0c5e4b3ddfd8ee6ce4ed20; A=0b81318e72433f301b4bd1a91aaadf1a1771947b; L=apps/viewer/src/lib
R=src/lib/clash/clash-released-shapes.test.ts; M=src/lib/clash/clash-catalog.model-range.test.ts
all touched '[cC]lash|opfsReopen|lib/agent-tools/'
# #14813 off: only the source of the top commit goes back, the tests stay
git checkout -q $A -- $L/clash/clash-catalog.ts $L/clash/gather-elements.ts && each red14813 $M
# #14850 off as well
git checkout -q $P -- $L/agent-tools/operations/clash.ts $L/clash/clash-released-shapes.ts $L/clash/gather-elements.ts && each red14850 $R
git checkout -q HEAD -- apps; each greenagain $R $M; echo "RC changed files left: $(git status --short | wc -l)"
# The commit below, the clash PR 962839acfc: the packages are the same, only the viewer's files differ
B=4ac5bb01bda6775d398ff47dfcc04359cc479e68; H=$(git rev-parse HEAD); git cat-file -e $B^{commit} 2>/dev/null || git fetch -q origin $B
git checkout -q --detach $P && echo "RC clash commit $(git rev-parse HEAD), packages changed against the build: $(git diff --name-only $H $P -- packages | wc -l)"
all clashtouched '[cC]lash|opfsReopen|lib/agent-tools/|lib/geometry-backing/|utils/instanced|lib/drawing/|view-pdf|measure'
renderer() { (cd packages/renderer && pnpm run test) > /tmp/$1.log 2>&1; local rc=$?; echo "RC $1 exit=$rc $(sed -E "s/$(printf '\033')\[[0-9;]*m//g" /tmp/$1.log | grep -aE '^ *(Test Files|Tests) |^# (tests|pass|fail|skipped) |^. (tests|pass|fail|skipped) [0-9]' | tr -s ' \n' ' ')"
  [ $rc = 0 ] || sed -E "s/$(printf '\033')\[[0-9;]*m//g" /tmp/$1.log | grep -aE '^ *(FAIL|not ok|✖) |AssertionError' | awk '!s[$0]++' | head -6 | cut -c1-180 | sed 's/^ */RC     /'; }
renderer renderergreen
T=$(git diff --name-only $B HEAD -- apps/viewer/src | grep '\.test\.' | sed 's#^apps/viewer/##')
# Every changed source file as on main; new files and the tests stay
git checkout -q $B -- $(git diff --name-only --diff-filter=M $B HEAD -- apps/viewer/src | grep -v '\.test\.') && each clasholdsource $T
git checkout -q HEAD -- apps
git checkout -q $B -- packages/renderer/src/scene-instance-layer.ts packages/renderer/src/scene-model-translation.ts && renderer rendererold
git checkout -q HEAD -- packages; echo "RC changed files left: $(git status --short | wc -l)"; git checkout -q --detach $H
