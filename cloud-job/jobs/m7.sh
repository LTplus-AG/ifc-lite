#!/bin/bash
# Types and tests of the mutations package and the touched viewer tests, for the first and then the second commit.
SECOND=83accdbb415ed14354f120092d4a1d8c3f3bb629
ROOT=$PWD
run() { # name, command
  local n=$1 rc; shift; "$@" > "$HOME/job/m7-$n.log" 2>&1; rc=$?
  echo "RC $n exit=$rc $(sed -E 's/\x1b\[[0-9;]*m//g' "$HOME/job/m7-$n.log" | grep -aE '^ *(Test Files|Tests) +[0-9]|^. (tests|pass|fail|skipped) [0-9]+$|^# (tests|pass|fail|skipped) ' | tr -s ' \n' ' ' | cut -c1-160)"
  [ $rc = 0 ] || sed -E 's/\x1b\[[0-9;]*m//g' "$HOME/job/m7-$n.log" | grep -aE -A9 'error TS|^ *(FAIL|×|✖) |^ *not ok |AssertionError' | cut -c1-240 | head -90
}
all() {
  cd "$ROOT/packages/mutations"
  run "$1-types" pnpm exec tsc --noEmit -p .
  run "$1-build" pnpm run build
  run "$1-tests" pnpm exec vitest run
  run "$1-testtypes" node ../../scripts/typecheck-tests.mjs
  cd "$ROOT/apps/viewer"
  run "$1-viewertypes" pnpm run typecheck
  run "$1-viewertesttypes" node ../../scripts/typecheck-tests.mjs
  run "$1-viewertests" env TEST_PATTERN='slices/mutation|export-changes-json|store-adapter' pnpm run test
  cd "$ROOT"
}
without() { # label, commit whose sources to use, commit to compare the tests with: the new tests must fail
  local n=$1 old=$2 base=$3 head v m
  head=$(git rev-parse HEAD); git fetch -q origin "$old" "$base"
  m=$(git diff --name-only --diff-filter=AM "$base" "$head" -- packages/mutations/src | grep '\.test\.ts$' | sed 's#^packages/mutations/##')
  v=$(git diff --name-only --diff-filter=AM "$base" "$head" -- apps/viewer/src | grep '\.test\.tsx\?$' | sed 's#^apps/viewer/##')
  for f in $(git diff --name-only --diff-filter=M "$old" "$head" -- packages/mutations/src apps/viewer/src | grep -v '\.test\.tsx\?$'); do git checkout -q "$old" -- "$f"; done
  if [ -n "$m" ]; then (cd packages/mutations; pnpm exec vitest run $m 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -aE '^ *FAIL |^ *Tests +' | sort -u | cut -c1-190 | sed "s/^ */MUT $n: /" | head -40); fi
  if [ -n "$v" ]; then (cd packages/mutations; pnpm exec tsc > /dev/null 2>&1); (cd apps/viewer; node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap $v 2>&1 | grep -aE '^ *not ok |^# (pass|fail) ' | cut -c1-190 | sed "s/^ */MUT $n: /" | head -30); fi
  git checkout -q -f "$head"; (cd packages/mutations; pnpm run build > /dev/null 2>&1)
}
BASE=ed3f16196e0d44f908cd98aa68a599287645ad3e
all first
run lint pnpm lint
without first-old 2fff915d7893a23af1095e08771d37c694f38d53 "$BASE"
without first-base "$BASE" "$BASE"
git checkout -q -- . ; git fetch -q origin "$SECOND"; git checkout -q --detach "$SECOND" && echo "RC second-checkout $(git rev-parse HEAD)" && all second
run second-lint pnpm lint
without second-old 41e2c3e49ad4acf3c0f77ea9f59822632e1d8b77 b7fa247163f4887140d6a043e084290c6cda0d3b
without second-base b7fa247163f4887140d6a043e084290c6cda0d3b b7fa247163f4887140d6a043e084290c6cda0d3b
