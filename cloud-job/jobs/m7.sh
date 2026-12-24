#!/bin/bash
# Types and tests of the mutations package and the touched viewer tests, for the first and then the second commit.
SECOND=de923480ac6e985e086f4677a1f1ba06b04a08d4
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
all first
git checkout -q -- . ; git fetch -q origin "$SECOND"; git checkout -q --detach "$SECOND" && echo "RC second-checkout $(git rev-parse HEAD)" && all second
