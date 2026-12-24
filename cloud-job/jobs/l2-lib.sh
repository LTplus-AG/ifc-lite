# Parts of a job that don't depend on each other run side by side; each writes its own log and RESULT line.
H=$HOME/job; mkdir -p $H/p
part() { # name, command
  local n=$1 t=$SECONDS rc; bash -c "$2" > $H/p/$n.log 2>&1 < /dev/null; rc=$?; sed -E 's/\x1b\[[0-9;]*m//g' $H/p/$n.log > $H/p/$n.txt
  { echo "RESULT $n exit=$rc $((SECONDS-t)) s $(grep -aE '^ *(Test Files|Tests) |^# (tests|pass|fail|skipped) ' $H/p/$n.txt | tr -s ' ' | tr '\n' ' ')"
    [ $rc = 0 ] || [ -n "${3:-}" ] || { grep -aE -A25 '^ *FAIL |^not ok |error TS' $H/p/$n.txt || tail -25 $H/p/$n.txt; } | cut -c1-220 | head -60
    [ -z "${3:-}" ] || grep -aE '^ *(×|FAIL) ' $H/p/$n.txt | cut -c1-170 | awk '!s[$0]++' | head -45; } > $H/p/$n.out
}
show() { wait; cat $H/p/*.out; }
# vitest on the test files that differ between two commits, for one package
touched() { git diff --name-only --diff-filter=d "$1" "$2" -- "packages/$3" | grep -E '\.test\.ts$' | sed "s#packages/$3/##" | tr '\n' ' '; }
