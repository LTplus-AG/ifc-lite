#!/bin/bash
# Browser proof for #14580 and #14740: "fifty" = 50 passes in a row under load, "eight" = the runs with a held answer.
H=$(cd "$(dirname "$0")" && pwd); L=$TMPDIR/m4; mkdir -p "$L"; export E2E_GPU_STRICT=0; unset CI
q() { local n=$1 rc; shift; "$@" > "$L/$n.log" 2>&1; rc=$?; echo "SETUP2 $n exit=$rc"; [ $rc = 0 ] || tail -15 "$L/$n.log"; return $rc; }
q viewer-build pnpm --filter @ifc-lite/viewer run build || { echo "RESULT STOPPED: viewer build failed"; exit 1; }
q ffmpeg pnpm exec playwright install ffmpeg
if ! command -v google-chrome >/dev/null; then
  q chrome pnpm exec playwright install --with-deps chrome || {
    q chromium pnpm exec playwright install --with-deps chromium || { echo "RESULT STOPPED: no browser can be installed"; exit 1; }
    B=$(node -p "require('@playwright/test').chromium.executablePath()"); mkdir -p /opt/google/chrome
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$B" > /opt/google/chrome/chrome; chmod +x /opt/google/chrome/chrome; echo "NOTE2 Chromium stands in for Chrome"; }
fi
D=apps/viewer/dist
serve() { node "$H/serve.mjs" "$PWD/$1" "$2" > "$L/serve-$2.log" 2>&1 & P=$!; sleep 2; }
cat > adapter-probe.mjs <<'J'
import { chromium } from '@playwright/test';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader'] });
const p = await b.newPage(); await p.goto('http://localhost:4397/');
console.log('ADAPTER', b.version(), await p.evaluate(async () => { const a = await navigator.gpu?.requestAdapter(); return a ? JSON.stringify([a.info.vendor, a.info.architecture, a.info.description, a.info.isFallbackAdapter]) : 'NONE'; }));
await b.close();
J
serve $D 4397; timeout 90 node adapter-probe.mjs > "$L/adapter.log" 2>&1; tail -5 "$L/adapter.log"; kill $P
grep -q '^ADAPTER' "$L/adapter.log" && ! grep -q 'NONE' "$L/adapter.log" || { echo "RESULT STOPPED: this machine has no WebGPU adapter in Chrome"; exit 1; }
pw() { # name, dist, port, filter, title, extra...
  local n=$1 d=$2 port=$3 t=$4 g=$5 rc s=$SECONDS; shift 5; serve "$d" "$port"
  PLAYWRIGHT_PORT=$port timeout 4200 pnpm exec playwright test --project=viewer-e2e-ci --retries=0 --reporter=list -g "$g" --output="$L/pw-$n" "$@" "$t" > "$L/$n.log" 2>&1; rc=$?; kill $P
  echo "RESULT $n exit=$rc $((SECONDS-s)) s load $(cut -d' ' -f1 /proc/loadavg) on $(nproc) cores: $(grep -aE '^ +[0-9]+ (passed|failed|flaky|skipped|did not run)' "$L/$n.log" | tr -s ' ' | tr '\n' ' ')"
  grep -aE 'Error:|got no answer|Expected:|Received:' "$L/$n.log" | sort | uniq -c | sort -rn | cut -c1-200 | head -8; return $rc; }
if [ "$1" = fifty ]; then
  pw one $D 4401 e2e/opfs-instant-reopen compact-paged || { echo "RESULT STOPPED: the first pass failed"; grep -aE -A25 '^ +1\)' "$L/one.log" | cut -c1-240 | head -60; exit 1; }
  # Two browsers at once are the load; both draw in software on the same cores.
  pw fifty $D 4402 e2e/opfs-instant-reopen compact-paged --repeat-each=50 --workers=2 --fully-parallel; rc=$?
  [ $rc = 0 ] || grep -aE -A25 '^ +[0-9]+\) ' "$L/fifty.log" | cut -c1-240 | head -90
  exit $rc
fi
for x in never read delay late; do cp -r $D dist-$x; node -e 'const f=require("fs"),[,p,s]=process.argv,h=f.readFileSync(p,"utf8");if(!h.includes("<head>"))process.exit(1);f.writeFileSync(p,h.replace("<head>",()=>"<head>"+f.readFileSync(s,"utf8").trim()))' dist-$x/index.html "$H/$x.html" || { echo "RESULT STOPPED: no <head>"; exit 1; }; done
cp "$H/old-held.ts" tests/e2e/old-reopen-held-pick.e2e.spec.ts
cp "$H/old-opfs.ts" tests/e2e/old-opfs-instant-reopen.e2e.spec.ts
pw a-must-fail dist-read 4411 /old-reopen-held-pick .
pw b-must-pass dist-read 4412 e2e/reopen-held-pick .
pw c-must-pass dist-delay 4413 e2e/reopen-held-pick .
pw d-must-pass $D 4414 e2e/reopen-held-pick .
pw e-must-fail dist-never 4415 e2e/reopen-held-pick .
pw f-must-fail dist-late 4416 /old-opfs-instant-reopen compact-paged
pw g-must-pass dist-late 4417 e2e/opfs-instant-reopen compact-paged
pw h-must-pass $D 4418 e2e/opfs-instant-reopen compact-paged
exit 0
