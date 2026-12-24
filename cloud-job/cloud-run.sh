#!/bin/bash
# Runs one test job on a cloud machine: cloud-run.sh <name> <commit> [shards <k> <n> [pattern]]
# Without "shards" it runs jobs/<name>.cmd. Progress: ~/job/progress, result: ~/job/report.txt, end marker: ~/job/done
set -u
HERE=$(cd "$(dirname "$0")" && pwd); NAME=$1; SHA=$2; MODE=${3:-cmd}
W=$HOME/job; rm -rf "$W"; mkdir -p "$W/tmp" "$W/tools"; R=$W/report.txt; T0=$SECONDS
export TMPDIR=$W/tmp/ TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
trap 'echo "TOTAL $((SECONDS-T0)) s" >> "$R"; touch "$W/done"' EXIT
note() { echo "$*" | tee -a "$R"; }
step() { # name, command: stops the job when it fails
  local n=$1 t=$SECONDS; shift; echo "$(date +%T) $n" >> "$W/progress"
  "$@" > "$W/$n.log" 2>&1; local rc=$?; note "SETUP $n rc=$rc $((SECONDS-t)) s"
  [ $rc = 0 ] || { tail -30 "$W/$n.log" >> "$R"; return $rc; }
}
note "JOB $NAME $* on $(uname -sm), $(nproc) cores"
git cat-file -e "$SHA^{commit}" 2>/dev/null || git fetch -q origin "$SHA" || { note "STOP: commit not found"; exit 1; }
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" && [ "$(git rev-parse HEAD)" = "$SHA" ] || { note "STOP: checkout failed"; exit 1; }
note "HEAD $(git rev-parse HEAD)"
if [ $MODE = cmd ] && [ -f "$HERE/jobs/$NAME.patch" ]; then
  git apply --index --whitespace=nowarn "$HERE/jobs/$NAME.patch" || { note "STOP: patch does not apply"; exit 1; }; note "with patch"
fi
step tools npm install --prefix "$W/tools" node@22.23.2 pnpm@10.8.1 || exit 1
export PATH="$W/tools/node_modules/.bin:$PATH"; hash -r; note "node $(node -v), pnpm $(pnpm -v)"
step install env CI=true pnpm install --frozen-lockfile --reporter=append-only || exit 1
step engine node scripts/fetch-prebuilt-wasm.mjs || {
  # A release commit names an engine that npm does not have yet: take the last published one.
  for p in wasm tiles3d; do v=$(npm view "@ifc-lite/$p" version); note "NOTE: @ifc-lite/$p from npm $v instead of this commit's own version"
    V=$v node -e "const f='packages/$p/package.json',fs=require('fs'),j=JSON.parse(fs.readFileSync(f));j.version=process.env.V;fs.writeFileSync(f,JSON.stringify(j,null,2))"; done
  step engine2 node scripts/fetch-prebuilt-wasm.mjs; git checkout -q -- packages/wasm/package.json packages/tiles3d/package.json
}
[ -s packages/wasm/pkg/ifc-lite_bg.wasm ] || { note "STOP: no engine"; exit 1; }
note "engine from npm, not built from this commit"
step build pnpm exec turbo run build --filter='./packages/*' --concurrency=4 --output-logs=errors-only || exit 1
C=packages/tiles3d/src/metadata-wasm/ifc_lite_context_bg.wasm; D=packages/tiles3d/dist/metadata-wasm
if [ -s "$C" ]; then mkdir -p "$D"; cp "$C" "$D/"; else note "NOTE: no context engine"; fi
step fixtures pnpm fixtures; step fixtures-check pnpm fixtures:check
echo "$(date +%T) tests" >> "$W/progress"; T1=$SECONDS
if [ $MODE = shards ]; then
  K=$4; N=$5; P=${6:-.}; cd apps/viewer; pids=()
  for h in 0 1; do
    TEST_PATTERN=$P TEST_SHARDS=$((N*2)) TEST_SHARD=$((K*2+h)) VIEWER_TEST_CONCURRENCY=2 \
      NODE_OPTIONS="--test-reporter=tap --test-reporter-destination=$W/half$h.tap" pnpm run test > "$W/half$h.log" 2>&1 & pids+=($!)
  done
  for h in 0 1; do wait ${pids[$h]}; rc=$?
    note "RESULT part $K of $N, half $h: exit=$rc $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$W/half$h.tap" | tr '\n' ' ')"
    [ $rc = 0 ] || [ -s "$W/half$h.tap" ] || tail -30 "$W/half$h.log" >> "$R"
    grep -aE '^ *not ok ' "$W/half$h.tap" | cut -c1-240 | head -30 >> "$R"
  done
  note "tests took $((SECONDS-T1)) s"
  # Two processes share the machine, so each file with a failure runs once more alone.
  fails=$(awk '/^ *not ok /{f=1} f&&/location:/{print; f=0}' "$W"/half?.tap | grep -oE 'src/[^:]+\.test\.tsx?' | sort -u)
  for f in $fails; do
    node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$f" > "$W/again" 2>&1; rc=$?
    note "AGAIN ALONE $f exit=$rc"; [ $rc = 0 ] || grep -aE -A12 '^ *not ok ' "$W/again" | cut -c1-220 | head -40 >> "$R"
  done
else
  eval "set -- $(cat "$HERE/jobs/$NAME.cmd")"; "$@" > "$W/command.log" 2>&1; rc=$?
  tail -c 14000 "$W/command.log" >> "$R"; note "COMMAND exit=$rc after $((SECONDS-T1)) s"
fi
