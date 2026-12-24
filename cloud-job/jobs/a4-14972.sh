# Short proof for two commits: TIP~1 is #14972 (merge), TIP is the groups of a split piece. Each new test passes, and fails without its fix.
. "$HERE/jobs/a4-common.sh"
S=packages/create/src/in-store
vt() { rc $1 pnpm --filter @ifc-lite/create exec vitest run $(printf "src/in-store/%s " $2); grep -aE 'Tests |AssertionError' $TMPDIR/$1 | sort | uniq -c | cut -c1-200 | head -12 | sed "s/^/$1 /"; }
vt split split-memberships.test.ts
vt merge room-merge-relations-14972.test.ts
vt neighbours "space-contents-14892.test.ts split-one-aggregate-14636.test.ts"
BASE=${TIP}~1; OLD="$S/room-store.ts $S/element-split.ts"; takeback
vt old-split-must-fail split-memberships.test.ts
BASE=${TIP}~2; TIP=${TIP}~1; OLD="$S/room-store.ts"; takeback
vt old-merge-must-fail room-merge-relations-14972.test.ts
grep -aE 'FAIL|Error:' $TMPDIR/split $TMPDIR/merge $TMPDIR/neighbours | cut -c1-230 | head -40
