# Tests of the touched area of 8a09c0da6a (#14895), then the red proof of its new tests.
. "$HERE/jobs/l1-lib.sh"
C=abacd7c5bc; B4=b4da168ef3bbb2bff9910c98dc3b7d638903e084; V=apps/viewer/src; G=src/lib/geometry-backing
C=$(git rev-parse $C^{commit}) || { git fetch -q --deepen=50 origin HEAD; C=$(git rev-parse abacd7c5bc^{commit}); }
all touched '[cC]lash|opfsReopen|lib/agent-tools/|lib/geometry-backing/|utils/instanced|lib/drawing/|useDrawing|view-pdf|measure|[eE]xploded|held-lift|[lL]evel-?([dD]isplay|[aA]rrival|[sS]hift)|lib/model-placement/|[eE]xport'
pkg() { (cd packages/$2 && pnpm run test) > /tmp/$1.log 2>&1; local rc=$?; echo "RC $1 exit=$rc $(sed -E "s/$(printf '\033')\[[0-9;]*m//g" /tmp/$1.log | grep -aE '^ *(Test Files|Tests) |^(#|.) (tests|pass|fail|skipped) [0-9]' | tr -s ' \n' ' ')"; }
pkg renderertests renderer; pkg geometrytests geometry
T="$G/stored-placement.test.tsx $G/moved-shapes.test.tsx $G/generation-replay.test.ts src/hooks/useDrawingRequests.shapes-moved.test.tsx src/hooks/useClash.storeys-move-during-run.test.tsx src/lib/clash/level-shift.test.ts"
# The review commit's source off, its tests stay
git checkout -q $B4 -- $(git diff --name-only --diff-filter=M $B4 HEAD -- $V | grep -v '\.test\.\|/test/') && each reviewfixesoff $T
git checkout -q HEAD -- apps
# The stored copy is not told about moves, as in tests/evidence/viewer-14895-moved-shapes
git apply -R tests/evidence/viewer-14895-moved-shapes/viewer-14895-moved-shapes.oracle.patch && each nottold $T
git checkout -q HEAD -- apps; each greenagain $T; echo "RC changed files left: $(git status --short | wc -l)"
