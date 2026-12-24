#!/bin/bash
# Runs one test job on a cloud machine: cloud-run.sh <name> <commit> [shards <k> <n> [pattern]]
#   or: cloud-run.sh <name> <commit> checks <main commit>   = lint, types, all node-guards of CI and pre-handoff on both merged
#   or: cloud-run.sh <name> <commit> rust "<crate> <crate>..."  = clippy for the workspace, nextest and doc tests for these crates, as in CI
# Without a mode it runs jobs/<name>.cmd. Progress: ~/job/progress, result: ~/job/report.txt, end marker: ~/job/done
set -u
HERE=$(cd "$(dirname "$0")" && pwd); NAME=$1; SHA=$2; MODE=${3:-cmd}
W=$HOME/job; rm -rf "$W"; mkdir -p "$W/tmp" "$W/tools"; R=$W/report.txt; T0=$SECONDS
export TMPDIR=$W/tmp/ TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# The run log cuts each message at about 2,000 characters: summary.txt has the result first, detail-1..3.txt the failures.
plain() { sed -E "s/$(printf '\033')\[[0-9;]*[A-Za-z]//g" "$@"; }
finish() {
  echo "TOTAL $((SECONDS-T0)) s" >> "$R"; touch "$W/command.log"
  plain "$R" > "$W/clean.txt"; plain "$W/command.log" > "$W/cmd.txt"; cat "$W/clean.txt" "$W/cmd.txt" > "$W/all.txt"
  {
    grep -aE '^(STOP|CHECKS|RESULT|COMMAND|AGAIN ALONE)' "$W/clean.txt" | cut -c1-200
    grep -aE '^RED ' "$W/clean.txt" | cut -c1-150 | head -8
    grep -aE '^ *not ok |^ *(FAIL|×|✖) |│ .FAIL. ' "$W/all.txt" | cut -c1-170 | awk '!s[$0]++' | head -8
    grep -aE '^ *(Test Files|Tests) +[0-9]|^. (tests|pass|fail|cancelled|skipped) [0-9]+$' "$W/cmd.txt" | cut -c1-100 | tail -16
    grep -aE '^(JOB|HEAD|with patch|merged with|TOTAL|tracked changes|NOTE)' "$W/clean.txt" | cut -c1-200
  } | head -c 1800 > "$W/summary.txt"
  grep -aE -A14 '^error|^RED |^ *not ok |^ *(FAIL|×|✖) |AssertionError|^Error|error TS|^SETUP .* rc=[1-9]' "$W/all.txt" | cut -c1-260 > "$W/fail.txt"
  # Rust: first every failed test, grouped by module, then the messages.
  if [ "$MODE" = rust ]; then
    { echo "FAILED TESTS by module"; sed -E 's/^ +//' "$W/cmd.txt" | grep -E '^(FAIL|SIGABRT|SIGKILL|SIGSEGV|TIMEOUT) +\[' | sed -E 's/^[A-Z]+ +\[[^]]*\] +(\([^)]*\) +)?//' | sort -u \
      | awk '{n=$NF; b=$(NF-1); k=split(n,q,"::"); m=b; for(i=1;i<k;i++) m=m"::"q[i]; if(!(m in g)){o[++c]=m}; g[m]=g[m]" "q[k]} END{for(i=1;i<=c;i++) print o[i]":"g[o[i]]}'; cat "$W/fail.txt"; } > "$W/fail2.txt"; mv "$W/fail2.txt" "$W/fail.txt"; fi
  [ -s "$W/lines-fail.txt" ] && cp "$W/lines-fail.txt" "$W/fail.txt"
  if [ "$MODE" = cmd ]; then { grep -aE '^(RC |MUT [^:]*: |STOPPED|RESULT )' "$W/cmd.txt" | cut -c1-200; cat "$W/fail.txt"; } > "$W/fail2.txt"; mv "$W/fail2.txt" "$W/fail.txt"; fi
  for i in 1 2 3; do tail -c +$(((i-1)*1700+1)) "$W/fail.txt" | head -c 1700 > "$W/detail-$i.txt"; done
  touch "$W/done"
}
trap finish EXIT
note() { echo "$*" | tee -a "$R"; }
step() { # name, command: stops the job when it fails
  local n=$1 t=$SECONDS; shift; echo "$(date +%T) $n" >> "$W/progress"
  "$@" > "$W/$n.log" 2>&1; local rc=$?; note "SETUP $n rc=$rc $((SECONDS-t)) s"
  [ $rc = 0 ] || { tail -30 "$W/$n.log" >> "$R"; return $rc; }
}
# lines / cargo: every line of jobs/<name>.lines is one command, run even if an earlier one failed.
lines() {
  local i=0 rc t c
  : > "$W/lines-fail.txt"
  while IFS= read -r c <&3; do
    [ -n "$c" ] || continue; i=$((i+1)); t=$SECONDS; echo "$(date +%T) cmd $i" >> "$W/progress"
    bash -c "$c" < /dev/null > "$W/l$i.log" 2>&1; rc=$?; plain "$W/l$i.log" > "$W/l$i.txt"
    { echo "=== cmd $i: $c"; cat "$W/l$i.txt"; } >> "$W/command.log"
    note "RESULT cmd$i exit=$rc $((SECONDS-t))s $(grep -aE '^ *(Test Files|Tests) +[0-9]|^. (tests|pass|fail|skipped) [0-9]+$|^ *Summary |^test result' "$W/l$i.txt" | awk '{$1=$1};1' | tail -6 | tr '\n' ';') :: ${c:0:110}"
    if [ $rc != 0 ]; then { echo "--- cmd $i exit $rc: $c"
      grep -aE -A14 '^error|Failed Tests|^ *not ok |^ *(FAIL|×|✖|SIGABRT|SIGSEGV|TIMEOUT) |AssertionError|error TS|panicked at|^RED |^\[#' "$W/l$i.txt" | cut -c1-260 | head -150
      echo "- tail"; tail -12 "$W/l$i.txt" | cut -c1-260; } >> "$W/lines-fail.txt"
    else grep -aE '^\[#' "$W/l$i.txt" | cut -c1-200 | head -40 >> "$W/lines-fail.txt"; fi
  done 3< "$HERE/jobs/$NAME.lines"
  note "tracked changes: $(git status --short | wc -l)"
}
note "JOB $NAME $* on $(uname -sm), $(nproc) cores"
git cat-file -e "$SHA^{commit}" 2>/dev/null || git fetch -q origin "$SHA" || { note "STOP: commit not found"; exit 1; }
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" && [ "$(git rev-parse HEAD)" = "$SHA" ] || { note "STOP: checkout failed"; exit 1; }
note "HEAD $(git rev-parse HEAD)"
if [ $MODE = cmd ] && [ -f "$HERE/jobs/$NAME.patch" ]; then
  git apply --index --whitespace=nowarn "$HERE/jobs/$NAME.patch" || { note "STOP: patch does not apply"; exit 1; }; note "with patch"
fi
# MERGE=<main commit> in front of the command: also the other modes run on the merge with main (branches from before 24 December lack the context engine).
if [ $MODE = checks ] || [ -n "${MERGE:-}" ]; then
  M=${MERGE:-${4:-}}; git cat-file -e "$M^{commit}" 2>/dev/null || git fetch -q origin "$M"
  # silent-revert in pre-handoff needs history: a shallow checkout makes it exit 2.
  [ "$(git rev-parse --is-shallow-repository)" != true ] || git fetch -q --deepen=2000 origin "$M" || note "NOTE: history not deepened"
  git -c user.name=cloud-check -c user.email=cloud-check@invalid merge -q --no-edit "$M" || { note "STOP: conflict with $M"; git status --short | grep '^U' >> "$R"; exit 1; }
  note "merged with $M: tree $(git rev-parse 'HEAD^{tree}')"
fi
step tools npm install --prefix "$W/tools" node@22.23.2 pnpm@10.8.1 || exit 1
export PATH="$W/tools/node_modules/.bin:$PATH"; hash -r; note "node $(node -v), pnpm $(pnpm -v)"
if [ $MODE = cargo ]; then
  step fixtures node scripts/fixtures/fetch-fixtures.mjs
  export CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only
  lines; exit 0
fi
if [ $MODE = rust ]; then
  step fixtures node scripts/fixtures/fetch-fixtures.mjs; step fixtures-check node scripts/fixtures/fetch-fixtures.mjs --check
  step toolchain bash -c 'cargo --version && cargo clippy --version' || exit 1
  nextest() { mkdir -p "$W/tools/bin"
    curl --proto '=https' -fsSL --retry 3 https://get.nexte.st/latest/linux | tar -xz -C "$W/tools/bin" && "$W/tools/bin/cargo-nextest" --version && return 0
    cargo install cargo-nextest --locked --root "$W/tools"; }
  step nextest nextest || exit 1
  export PATH="$W/tools/bin:$PATH" CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1
  if command -v ld.lld >/dev/null && command -v clang >/dev/null; then
    export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=clang CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS="-C link-arg=-fuse-ld=lld"; fi
  PK=(); for c in $4; do PK+=(-p "$c"); done
  run() { local n=$1 t=$SECONDS rc; shift; echo "$(date +%T) $n" >> "$W/progress"; "$@" > "$W/$n.log" 2>&1; rc=$?; cat "$W/$n.log" >> "$W/command.log"
    note "RESULT $n exit=$rc $((SECONDS-t)) s $(grep -aE '^ *Summary |^test result' "$W/$n.log" | cut -c1-160 | head -4 | tr -s ' ' | tr '\n' ' ')"
    [ $rc = 0 ] || grep -aE -A12 '^error|^ *(FAIL|SIGABRT|SIGKILL|TIMEOUT) \[' "$W/$n.log" | cut -c1-240 | head -60 >> "$R"; }
  run lockfile cargo metadata --locked --format-version 1 --no-deps
  run clippy cargo clippy --workspace --all-targets -- -D warnings
  export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only
  run nextest-run cargo nextest run "${PK[@]}" --profile ci
  run doctests cargo test "${PK[@]}" --doc
  note "tracked changes: $(git status --short | wc -l)"; df -h "$HOME" | tail -1 >> "$R"; exit 0
fi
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
if [ $MODE = lines ]; then
  lines
elif [ $MODE = shards ]; then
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
elif [ $MODE = checks ]; then
  export W; mkdir -p "$W/g"
  one() { local n=${1%%:*} c=${1#*:} t=$SECONDS rc; bash -c "$c" > "$W/g/$n.log" 2>&1 < /dev/null; rc=$?; echo "$rc $n $((SECONDS-t))s $c" >> "$W/g/res"; }
  export -f one
  python3 - > "$W/g/list" <<'P'
import re
t=open('.github/workflows/test.yml').read().split('\n')
s=next(i for i,l in enumerate(t) if l=='  node-guards:'); e=next(i for i in range(s+1,len(t)) if re.match(r'  \S.*:$',t[i]))
for l in t[s:e]:
    m=re.search(r'(?:run:\s*|^\s+)((?:node|pnpm|python3|bash)\s+.*)$',l)
    if m and not l.strip().startswith('#') and 'pnpm install' not in l: print(m.group(1))
P
  note "$(wc -l < "$W/g/list") commands in the CI job node-guards"
  grep -vE '^pnpm (fixtures|fixtures:check|test:packed)$' "$W/g/list" | sed "s#^node scripts/check-source-text-assertions.mjs\$#& --base $M#" | grep -n '' > "$W/g/run"
  one 'lint:pnpm lint'
  one 'types:pnpm typecheck'
  one 'viewerbuild:pnpm --filter @ifc-lite/viewer run build'
  tr '\n' '\0' < "$W/g/run" | xargs -0 -P3 -I{} bash -c 'one "$1"' _ {}
  one 'packed:pnpm test:packed'
  one "prehandoff:node scripts/pre-handoff.mjs --base $M"
  note "CHECKS: $(wc -l < "$W/g/res") ran, $(grep -c '^0 ' "$W/g/res") green, $((SECONDS-T1)) s"
  grep -E ' (lint|types|viewerbuild|packed|prehandoff) ' "$W/g/res" >> "$R"
  grep -v '^0 ' "$W/g/res" | while read -r rc n s c; do echo "RED $rc $c"; tail -15 "$W/g/$n.log" | cut -c1-300; done >> "$R"
  grep -aE "(PASS|FAIL|SKIP)" "$W/g/prehandoff.log" | cut -c1-200 | tail -25 >> "$R"
  note "tracked changes: $(git status --short | wc -l)"
else
  eval "set -- $(cat "$HERE/jobs/$NAME.cmd")"; "$@" > "$W/command.log" 2>&1; rc=$?
  tail -c 14000 "$W/command.log" >> "$R"; note "COMMAND exit=$rc after $((SECONDS-T1)) s"
fi
