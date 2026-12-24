# T <label> <test files>: runs viewer tests and prints each failure in a few short lines.
T() {
  l=$1; shift
  node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=600000 --test-reporter=tap "$@" > /tmp/$l.tap 2>&1; r=$?
  echo "MUT $l: rc=$r $(grep -E '^# (tests|pass|fail|cancelled) ' /tmp/$l.tap | tr '\n' ' ')"
  if [ "${l#base}" != "$l" ]; then
    awk '/^ *not ok /{f=1;n=0;sub(/^ *not ok /,"");print "* " substr($0,1,90);next} /^ *(ok |\.\.\.)/{f=0} f&&/^ *(duration_ms|type|---|failureType|code|name|stack|operator)/{next} f&&/node:internal|node_modules/{next} f&&n<7{n++;sub(/^ */,"");print substr($0,1,130)}' /tmp/$l.tap | head -90 | sed "s/^/MUT $l: /"
  else
    grep -E '^ *not ok' /tmp/$l.tap | sed -E 's/^ *not ok /MUT '$l': red /' | cut -c1-80 | head -40
  fi
}
