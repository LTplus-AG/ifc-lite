#!/bin/bash
# F&F #15093: panel test on Linux with the production build, proof that the new check can fail, German and Russian pictures.
export IFCLITE_BROWSER_CHANNEL=chromium PLAYWRIGHT_PORT=4517 PORT=4517
t(){ timeout 600 pnpm exec playwright test --project=viewer-e2e-ci panel-close-in-reach --workers="$2" --fully-parallel --output="ff-out/$1" ${3:+-g "$3"} > "ff-out/$1.txt" 2>&1; echo "FF $1 exit=$?"; sed 's/\x1b\[[0-9;]*m//g' "ff-out/$1.txt" | grep -aE '✓|✘|cut off:| passed| failed|Error:' | sort -u | cut -c1-400; }
mkdir -p ff-out; git rev-parse HEAD
# Pop has only Playwright's own Chromium.
sed -i "s/channel: 'chrome'/channel: 'chromium'/" playwright.config.ts; grep -c "channel: 'chromium'" playwright.config.ts
pnpm --filter @ifc-lite/viewer exec vite preview --port 4517 --strictPort > ff-out/preview.log 2>&1 & V=$!
trap 'pkill -P $V 2>/dev/null; kill $V 2>/dev/null' EXIT
for _ in $(seq 60); do curl -sf -o /dev/null http://localhost:4517/ && break; sleep 1; done
t green 3
node ff-tools/shots.mjs 4517 linux; echo "FF shots exit=$?"
c=$(grep -l 'button-label' apps/viewer/dist/assets/*.css); cp $c ff-out/css.bak
sed -i 's/overflow-wrap:anywhere;hyphens:auto/word-break:break-all;hyphens:auto/' $c; cmp -s $c ff-out/css.bak && echo "FF mutation did not apply"
t mutant 1 'whole, de'
cp ff-out/css.bak $c
sed -E -i 's/(button-label[^{}]*)\{flex-wrap:wrap\}/\1{flex-wrap:nowrap}/' $c; cmp -s $c ff-out/css.bak && echo "FF row mutation did not apply"
t rowmutant 1 'share a row'
cp ff-out/css.bak $c
echo "FF expected: green exit=0, mutant exit=1 with 'broken word', rowmutant exit=1"
