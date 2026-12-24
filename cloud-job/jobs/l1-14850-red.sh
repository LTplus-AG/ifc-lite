# Red proof for #14850 and #14813, run inside the cloud job's checkout of 684e952f6d.
P=962839acfc1075a71f0c5e4b3ddfd8ee6ce4ed20; A=0b81318e72433f301b4bd1a91aaadf1a1771947b; L=apps/viewer/src/lib
t() { local n=$1 rc; shift
  (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$@") > /tmp/$n.tap 2>&1; rc=$?
  echo "RC $n exit=$rc $(grep -aE '^# (tests|pass|fail|skipped) ' /tmp/$n.tap | tr '\n' ' ')"
  grep -aE '^ *not ok ' /tmp/$n.tap | cut -c1-190 | sed "s/^ */RC   $n: /"
  grep -aE '# SKIP' /tmp/$n.tap | cut -c1-170 | sed "s/^ */RC   $n skipped: /" | head -4; }
R=src/lib/clash/clash-released-shapes.test.ts; M=src/lib/clash/clash-catalog.model-range.test.ts
t green $R $M
# #14813 off: only the source of the top commit goes back, tests stay
git checkout -q $A -- $L/clash/clash-catalog.ts $L/clash/gather-elements.ts; t red14813 $M
# #14850 off as well
git checkout -q $P -- $L/agent-tools/operations/clash.ts $L/clash/clash-released-shapes.ts $L/clash/gather-elements.ts; t red14850 $R
git checkout -q HEAD -- apps; t greenagain $R $M
