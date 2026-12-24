bash -c 'M=4ac5bb01bd; git fetch -q origin main; cd packages/export
t() { n=$1; shift; pnpm exec vitest run "$@" > $TMPDIR/$n.log 2>&1; echo "RC $n $?"; grep -aE "^ *(FAIL|×|Test Files|Tests|Duration) |Error:|section-export-safety" $TMPDIR/$n.log | cut -c1-240 | head -25; }
t branch-full; for i in 1 2 3; do t branch-alone$i --reporter=verbose src/section-export-safety.test.ts; done
git checkout -q --detach $M; git log -1 --format="RC now-on %H"
t main-full; for i in 1 2 3; do t main-alone$i --reporter=verbose src/section-export-safety.test.ts; done'
