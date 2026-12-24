# ifc-history three times, against the CLI built from this checkout
H=$HOME/job
for i in 1 2 3; do
  node --test --test-reporter=tap tools/ifc-history/walk.test.mjs > $H/h$i.log 2>&1; rc=$?
  echo "RESULT ifc-history-$i exit=$rc $(grep -aE '^# (tests|pass|fail|skipped) ' $H/h$i.log | tr '\n' ' ')"
  grep -aE -A30 '^not ok ' $H/h$i.log | cut -c1-220
done
