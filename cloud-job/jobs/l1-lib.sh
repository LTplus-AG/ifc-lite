# Helpers for the L1 test jobs; run inside the checkout of the commit under test.
N="node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap"
counts() { grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$1" | tr '\n' ' '; }
# all <name> <pattern>: every viewer test file that matches, two at a time
all() { local n=$1 p=$2 rc f; f=$(cd apps/viewer && find src -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) | sort | grep -E "$p")
  (cd apps/viewer && $N --test-concurrency=2 $f) > /tmp/$n.tap 2>&1; rc=$?
  echo "RC $n exit=$rc files=$(echo "$f" | wc -l) $(counts /tmp/$n.tap)"
  grep -aE '^ *not ok ' /tmp/$n.tap | cut -c1-180 | sed "s/^ */RC   $n: /" | head -12
  grep -aE '# SKIP' /tmp/$n.tap | cut -c1-150 | sed "s/^ */RC   $n skipped: /" | head -5; }
# each <name> <file>...: one line for each file, with the first failure and its message
each() { local n=$1 f rc o; shift
  for f in "$@"; do o=/tmp/$n.$(basename "$f").tap; (cd apps/viewer && $N "$f") > "$o" 2>&1; rc=$?
    echo "RC $n $(basename "$f") exit=$rc $(counts "$o")"
    [ $rc = 0 ] || { grep -aE '^ *not ok ' "$o" | head -1 | cut -c1-150 | sed 's/^ */RC     /'; grep -aE '^ *error:' -A1 "$o" | head -2 | tr -s ' \n' ' ' | cut -c1-180 | sed 's/^ */RC     /'; echo; }
  done; }
