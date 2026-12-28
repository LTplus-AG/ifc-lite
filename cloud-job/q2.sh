#!/bin/bash
# #14673 R6: why the TS export tests exit 1, on the candidate and on its parent.
W=$HOME/err; mkdir -p $W/tools; cd "$(git rev-parse --show-toplevel)"
export TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
npm install --silent --prefix $W/tools node@22.23.2 pnpm@10.8.1 >$W/npm.log 2>&1; export PATH="$W/tools/node_modules/.bin:$PATH"
git worktree add -q --detach $W/repo HEAD && cd $W/repo
for s in a2a0fad05770551586acea8c1a43392886afa022 4cd0fb8919c52561b82dcf0431ce1f649b65c2df; do
  git cat-file -e "$s^{commit}" 2>/dev/null || git fetch -q origin "$s"; git checkout -q -f --detach "$s"
  CI=true pnpm install --frozen-lockfile --reporter=append-only >$W/i.log 2>&1; i=$?
  node scripts/fetch-prebuilt-wasm.mjs >$W/w.log 2>&1; w=$?
  pnpm test --filter=@ifc-lite/export --force >$W/t.log 2>&1; rc=$?
  echo "HEAD ${s:0:8} install=$i wasm=$w test=$rc"
  sed -E "s/$(printf '\033')\[[0-9;]*m//g" $W/t.log >$W/t.txt
  grep -aE ' (Test Files|Tests) +[0-9]' $W/t.txt | tail -2 | cut -c1-120
  [ $rc = 0 ] || { grep -aE '✗|×| FAIL |^Error|AssertionError|error TS|ERR_|Failed:|command finished with error' $W/t.txt | cut -c1-150 | awk '!x[$0]++' | head -8; }
  git checkout -q -- . 
done
