t() { n=$1; shift; "$@" > "$TMPDIR/$n" 2>&1; rc=$?; echo "RC $rc $n $(grep -aE '^ *Tests +[0-9]' "$TMPDIR/$n" | tail -1 | tr -s ' ')"; [ $rc = 0 ] || grep -aE -A12 'error TS|^ *FAIL|AssertionError' "$TMPDIR/$n" | head -60; }
suite() { t "suite-$1" bash -c "cd packages/$1 && pnpm exec vitest run --maxWorkers=2 --reporter=verbose"; }
types() { t "types-$1" bash -c "cd $2 && node $3/scripts/typecheck-tests.mjs"; }
( for p in parser export georef-check sdk; do suite $p; done ) & ( for p in create mutations site-context; do suite $p; done; for p in parser export georef-check sdk create site-context; do types $p packages/$p ../..; done; types viewer apps/viewer ../.. ) & wait
echo "RC - vectors: $(grep -acE '✓.*georef-edit-scaled-(one|nonfinite)-factor' "$TMPDIR/suite-export") of 2, axis pair: $(grep -acE '✓.*map-axis-pair' "$TMPDIR/suite-parser")"
grep -ahE '^ *↓' "$TMPDIR"/suite-* | sed 's/^ */RC - skipped /' | cut -c1-150 | head -12
