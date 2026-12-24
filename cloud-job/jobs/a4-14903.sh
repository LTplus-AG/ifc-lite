# Short proof for #14903: the new test passes, and fails with the viewer code before the fix.
BASE=${TIP}~1; OLD="apps/viewer/src/lib apps/viewer/src/store apps/viewer/src/sdk apps/viewer/src/components packages/rules/src"
. "$HERE/jobs/a4-common.sh"
cd apps/viewer
V="node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap src/lib/collab/room-joiner-adds.test.ts"
sum() { grep -aE '^# (tests|pass|fail)' $TMPDIR/$1 | tr '\n' ' '; echo; }
rules() { rc $1 pnpm --filter @ifc-lite/rules exec vitest run src/filter/filter-evaluate-shared-file-schema.test.ts; }
rc new $V; sum new
cd ../..; rules rules-new
# The tests of review round 1 must fail with the code that was reviewed, and only those.
R=4c15361583f9c0bba74c7dadb08ba140b839b6c3; C=apps/viewer/src/lib/collab
E="$C/file-records.ts $C/room-step-export.ts $C/room-step-source.ts $C/room-structured-attributes.ts $C/room-symbolic-source.ts packages/rules/src/filter/effective-filter-fields.ts"
git fetch -q --depth=1 origin $R && git checkout -q $R -- $E && echo "round-1 code in place"
rules round1-rules-must-fail
cd apps/viewer; rc round1-must-fail $V; sum round1-must-fail; cd ../..
grep -aE '^ *not ok ' $TMPDIR/round1-must-fail | cut -c1-200 | sed 's/^ */ROUND1 /'
git checkout -q HEAD -- $E
takeback; rules old-rules-must-fail; cd apps/viewer
rc old-code-must-fail $V; sum old-code-must-fail
grep -aE "^ *error: " $TMPDIR/old-code-must-fail | sort | uniq -c | cut -c1-160 | head -4 | sed 's/^/OLD /'
grep -aE -A14 '^ *not ok ' $TMPDIR/new | grep -aE 'not ok|error:|location|expected|actual|room-|src/' | cut -c1-230 | head -60
