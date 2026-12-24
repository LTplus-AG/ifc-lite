# 14726, step 1: no fix yet. The same tests on main, on main + R6 (#14797, #14928) and on main + M1 (without and with #14916). Red lines are findings, not failures of the run.
F=src/hooks/ingest/streamedStorageLoss.test.tsx
T() { ( cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=60000 --test-reporter=tap "$@" ) > "$TMPDIR/t.log" 2>&1; echo "exit=$? $(grep -E '^# (tests|pass|fail|skipped) ' "$TMPDIR/t.log" | tr '\n' ' ')"; }
red() { grep -E '^ *not ok ' "$TMPDIR/t.log" | sed -E 's/^ *not ok [0-9]+ - //; s/ \(\\?#14726\)//' | cut -c1-130; }
need() { git cat-file -e $1^{commit} 2>/dev/null || git fetch -q --depth=1 origin $1; }
on() { need $1; need $2; git diff $1 $2 -- apps/viewer | git apply && echo "applied $2" || echo "NOT APPLIED $2"; }
clean() { git checkout -q HEAD -- apps/viewer; git clean -fdq apps/viewer/src; }

echo "RESULT types $(cd apps/viewer && node ../../scripts/tsc7.mjs --noEmit > "$TMPDIR/ty.log" 2>&1; echo exit=$?)"; grep 'error TS' "$TMPDIR/ty.log" | cut -c1-200 | head -8

echo "RESULT main 4ac5bb01bd $(T $F)"; red > "$TMPDIR/main.red"; cat "$TMPDIR/main.red"
echo "--- what main shows"; grep -oE 'SEEN .*' "$TMPDIR/t.log" | sort | uniq -c | sort -rn | cut -c1-420 | head -12
echo "--- first errors"; grep -E "^ *(error|stack):|Error:" "$TMPDIR/t.log" | sort | uniq -c | sort -rn | cut -c1-260 | head -6

on 5158af8e9d7ff3348522790249648af6a327b21e ebb4dca58abac5b96427d18c1fb631ad46f224b1
echo "RESULT main+R6 ebb4dca58a $(T $F)"; red > "$TMPDIR/r6.red"
echo "--- red on main, green with R6"; grep -vxFf "$TMPDIR/r6.red" "$TMPDIR/main.red"
echo "--- red with R6"; cat "$TMPDIR/r6.red"
clean

for M in 420d8abd5c94516364a37326ff84eb750e7a3e98 9c90877552e339d092b40ac3d9e50724841464b6; do
  on ed3f16196e0d44f908cd98aa68a599287645ad3e $M
  echo "RESULT main+M1 $M $(T $F)"; red > "$TMPDIR/m1.red"
  echo "--- red on main, green here"; grep -vxFf "$TMPDIR/m1.red" "$TMPDIR/main.red"
  echo "--- red here, green on main"; grep -vxFf "$TMPDIR/main.red" "$TMPDIR/m1.red"
  clean
done
echo "RESULT clean $(git status --short | wc -l)"
