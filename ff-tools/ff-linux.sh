#!/bin/bash
# F&F #15093: panel test on Linux with the production build, proof that the new checks can fail, German and Russian pictures.
# Pop has an older Playwright Chromium than this tree asks for; nothing gets installed, the newest one present is used.
export FF_CHROME=${FF_CHROME:-$HOME/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome}
export PLAYWRIGHT_PORT=4517 PORT=4517
t(){ timeout 600 pnpm exec playwright test --project=viewer-e2e-ci panel-close-in-reach --workers="$2" --fully-parallel --output="ff-out/$1" ${3:+-g "$3"} > "ff-out/$1.txt" 2>&1; echo "FF $1 exit=$?"; sed -i 's/\x1b\[[0-9;]*m//g' "ff-out/$1.txt"; grep -aE '✓|✘|cut off:|broken word|^ +[-+] .*(stacked|inside|apart|secondWhole)| passed| failed| skipped|Error:' "ff-out/$1.txt" | sort -u | cut -c1-400; }
mkdir -p ff-out/shots; rm -f ff-out/shots/*.png; git rev-parse HEAD; "$FF_CHROME" --version || { echo "FF no browser at $FF_CHROME"; exit 2; }
git checkout -q -- playwright.config.ts
sed -i 's/launchOptions: {/launchOptions: { executablePath: process.env.FF_CHROME,/' playwright.config.ts; echo "config places: $(grep -c FF_CHROME playwright.config.ts)"
c=$(grep -l 'button-label' apps/viewer/dist/assets/*.css); [ "$(echo "$c" | wc -l)" = 1 ] || { echo "FF css files: $c"; exit 2; }
grep -q 'overflow-wrap:anywhere;hyphens:auto' "$c" && grep -qE 'button-label[^{}]*\{flex-wrap:wrap\}' "$c" || { echo "FF built css is not the unchanged fix"; exit 2; }
pnpm --filter @ifc-lite/viewer exec vite preview --port 4517 --strictPort > ff-out/preview.log 2>&1 & V=$!
trap 'cp ff-out/css.bak "$c"; git checkout -q -- playwright.config.ts; pkill -P $V 2>/dev/null; kill $V 2>/dev/null' EXIT
cp "$c" ff-out/css.bak
for _ in $(seq 60); do curl -sf -o /dev/null http://localhost:4517/ && break; sleep 1; done
t green 3
node ff-tools/shots.mjs 4517 linux; echo "FF shots exit=$? pictures=$(ls ff-out/shots/*.png 2>/dev/null | wc -l)"
sed -i 's/overflow-wrap:anywhere;hyphens:auto/word-break:break-all;hyphens:auto/' "$c"; cmp -s "$c" ff-out/css.bak && echo "FF mutation did not apply"
t mutant 1 'whole, de'; grep -q 'broken word' ff-out/mutant.txt && echo "FF mutant red for the right reason" || echo "FF mutant WRONG REASON"
cp ff-out/css.bak "$c"
sed -E -i 's/(button-label[^{}]*)\{flex-wrap:wrap\}/\1{flex-wrap:nowrap}/' "$c"; cmp -s "$c" ff-out/css.bak && echo "FF row mutation did not apply"
t rowmutant 1 'share a row'; grep -qE '^ +[-+] .*(stacked|inside|apart|secondWhole)' ff-out/rowmutant.txt && echo "FF rowmutant red for the right reason" || echo "FF rowmutant WRONG REASON"
echo "FF expected: green exit=0 with 7 passed, 32 pictures, mutant and rowmutant exit=1 for the right reason"
