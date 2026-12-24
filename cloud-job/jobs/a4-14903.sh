# Short proof for #14903: the new test passes, and fails with the viewer code before the fix.
BASE=${TIP}~1; OLD="apps/viewer/src/lib apps/viewer/src/store apps/viewer/src/sdk apps/viewer/src/components"
. "$HERE/jobs/a4-common.sh"
cd apps/viewer
V="node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap src/lib/collab/room-joiner-adds.test.ts"
sum() { grep -aE '^# (tests|pass|fail)' $TMPDIR/$1 | tr '\n' ' '; echo; }
rc new $V; sum new
cd ../..; takeback; cd apps/viewer
rc old-code-must-fail $V; sum old-code-must-fail
grep -aE "^ *error: " $TMPDIR/old-code-must-fail | sort | uniq -c | cut -c1-160 | head -4 | sed 's/^/OLD /'
grep -aE -A14 '^ *not ok ' $TMPDIR/new | grep -aE 'not ok|error:|location|expected|actual|room-|src/' | cut -c1-230 | head -60
