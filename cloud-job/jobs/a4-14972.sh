# Short proof for two commits: TIP~1 is #14972 (merge), TIP is the groups of a split piece. Each new test passes, and fails without its fix.
. "$HERE/jobs/a4-common.sh"
S=packages/create/src/in-store
vt() { rc $1 pnpm --filter @ifc-lite/create exec vitest run $(printf "src/in-store/%s " $2); grep -aE 'Tests |AssertionError' $TMPDIR/$1 | sort | uniq -c | cut -c1-200 | head -12 | sed "s/^/$1 /"; }
vt split split-memberships.test.ts
vt merge room-merge-relations-14972.test.ts
vt neighbours "space-contents-14892.test.ts split-one-aggregate-14636.test.ts"
# The tests of each review round must fail with the code that was reviewed in it, and only those.
R2=36595edfde75d0f56fdbdaaa7c4c19c9e1cb6ce4
E="$S/edit/space-boundaries.ts $S/edit/space-memberships.ts $S/edit/split-memberships.ts"
git fetch -q --depth=1 origin $R2 862ed5368e4ed7d810b3d415e762b6e1dad0d838
for round in 1:862ed5368e4ed7d810b3d415e762b6e1dad0d838 2:$R2; do n=${round%%:*}
  # The call in room-store.ts is the one of round 2 for both; it only passes less to the function.
  git checkout -q ${round#*:} -- $E && git checkout -q $R2 -- $S/room-store.ts && echo "round-$n code in place"
  vt round$n-split-must-fail split-memberships.test.ts
  vt round$n-merge-must-fail room-merge-relations-14972.test.ts
  grep -ahE '^ *FAIL ' $TMPDIR/round$n-split-must-fail $TMPDIR/round$n-merge-must-fail | sort -u | cut -c1-200 | sed "s/^/ROUND$n/"
  git checkout -q HEAD -- $E $S/room-store.ts
done
BASE=${TIP}~1; OLD="$S/room-store.ts $S/element-split.ts"; takeback
vt old-split-must-fail split-memberships.test.ts
BASE=${TIP}~2; TIP=${TIP}~1; OLD="$S/room-store.ts"; takeback
vt old-merge-must-fail room-merge-relations-14972.test.ts
grep -aE 'FAIL|Error:' $TMPDIR/split $TMPDIR/merge $TMPDIR/neighbours | cut -c1-230 | head -40
