# Bundle K4: its new tests are green, and red without each part of the fix. One build, at the top commit.
. "$HERE/jobs/l1-lib.sh"
H=$(git rev-parse HEAD); M=808ff141012b84cfc94da216e2912c84f130d6a3; A=apps/viewer/src
git cat-file -e "$H~24^{commit}" 2>/dev/null || git fetch -q --deepen=60 origin "$H"
[ "$(git rev-parse "$H~24")" = $M ] || { echo "RC STOPPED: $M is not 24 commits below"; exit 1; }
src() { git diff --name-only --diff-filter="$1" "$2" "$3" -- $A | grep -v '\.test\.\|/test/'; }
tests() { git diff --name-only "$1" "$2" -- $A | grep '\.test\.' | sed 's#^apps/viewer/##'; }
back() { git checkout -q -f --detach "$H"; }
pkg() { (cd packages/$2 && pnpm run test) > /tmp/$1.log 2>&1; local rc=$?; sed -E "s/$(printf '\033')\[[0-9;]*m//g" /tmp/$1.log > /tmp/$1.txt
  echo "RC $1 exit=$rc $(grep -aE '^ *(Test Files|Tests) |^(#|.) (tests|pass|fail|skipped) [0-9]' /tmp/$1.txt | tr -s ' \n' ' ')"
  [ $rc = 0 ] || grep -aE '^ *(FAIL|not ok|✖) ' /tmp/$1.txt | awk '!s[$0]++' | head -3 | cut -c1-150 | sed 's/^ */RC     /'; }
R=src/lib/clash/clash-released-shapes.test.ts; G=src/lib/clash/clash-catalog.model-range.test.ts
each green $(tests $M $H); pkg greenrenderer renderer; pkg greengeometry geometry
# clash (#14803 #14840 #14887 #14894 #14902): its commit, with every changed source file as on main
git checkout -q --detach "$H~10" && git checkout -q $M -- $(src M $M "$H~10") && each redclash $(tests $M "$H~10")
git checkout -q -f --detach "$H~10" && git checkout -q $M -- packages/renderer/src/scene-instance-layer.ts packages/renderer/src/scene-model-translation.ts && pkg redrenderer renderer; back
# #14813, then #14850: the source of the commit below, the tests as they are now
git checkout -q --detach "$H~9" && git checkout -q "$H" -- apps/viewer/$G && each red14813 $G; back
git checkout -q --detach "$H~10" && git checkout -q "$H" -- apps/viewer/$R && each red14850 $R; back
# #14935 and #14895: as in tests/evidence
git apply -R tests/evidence/viewer-14935-held-lift/viewer-14935-held-lift.oracle.patch && each red14935 $(tests "$H~8" "$H~4"); back
git apply -R tests/evidence/viewer-14895-moved-shapes/viewer-14895-moved-shapes.oracle.patch && each red14895 $(tests "$H~4" "$H~1"); back
# the review commit of #14895
git checkout -q "$H~2" -- $(src M "$H~2" "$H~1") && each redreview $(tests "$H~2" "$H~1"); back
echo "RC changed files left: $(git status --short | wc -l)"
