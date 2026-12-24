# $BASE and $TIP: the commits before and after the fix; $OLD: the paths that are taken back for the red run.
git cat-file -e $BASE 2>/dev/null || git fetch -q --deepen=30 origin $TIP
rc() { local n=$1; shift; "$@" > $TMPDIR/$n 2>&1; echo "RC $n $?"; }
gates() {
  rc lint pnpm lint
  rc types pnpm typecheck
  rc testtypes node scripts/typecheck-tests.mjs --all
  rc api node scripts/check-api-surface.mjs
  rc handoff node scripts/pre-handoff.mjs --base $MERGE
  grep -ahE 'error TS' $TMPDIR/types $TMPDIR/testtypes | cut -c1-260 | sort -u | head -20
  grep -aE '(FAIL|not ok)' $TMPDIR/handoff | cut -c1-240 | head -15
  grep -aE -B1 -A6 '^ *(error|x|×)' $TMPDIR/lint | cut -c1-200 | head -20
}
takeback() { git diff $BASE $TIP -- $OLD ':!*.test.ts' | git apply -R; echo "taken back: $(git status --short | wc -l) files"; }
