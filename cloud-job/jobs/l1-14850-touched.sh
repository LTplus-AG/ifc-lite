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
