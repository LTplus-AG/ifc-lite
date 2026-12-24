# l5-suite.sh <part 0..2>...: parts of three of the whole viewer suite, as the mode "shards" runs them, text of each failure
H=$(cd "$(dirname "$0")" && pwd); W=$HOME/job; cd apps/viewer || exit 1; all=0
for K in "$@"; do p=(); s=$SECONDS
  for h in 0 1; do TEST_PATTERN=. TEST_SHARDS=6 TEST_SHARD=$((K*2+h)) VIEWER_TEST_CONCURRENCY=2 \
    NODE_OPTIONS="--test-reporter=tap --test-reporter-destination=$W/p$K-$h.tap" pnpm run test > "$W/p$K-$h.log" 2>&1 & p+=($!); done
  for h in 0 1; do wait ${p[$h]}; r=$?; t="$W/p$K-$h.tap"; [ $r = 0 ] || all=1
    echo "RC $r viewer part $K of 3, half $h: $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$t" | tr -d '#\n')"; [ -s "$t" ] || tail -5 "$W/p$K-$h.log" | sed 's/^/RC /'; done
  echo "RC part $K took $((SECONDS-s)) s"
done
grep -haoE '# SKIP.*' "$W"/p?-?.tap | cut -c1-120 | sort | uniq -c | sort -rn | head -8 | sed 's/^/RC skipped /'
for t in "$W"/p?-?.tap; do node "$H/l5-tap.mjs" "$t"; done
for f in $(awk '/^ *not ok /{f=1} f&&/location:/{print; f=0}' "$W"/p?-?.tap | grep -oE 'src/[^:]+\.test\.tsx?' | sort -u); do
  node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$f" > "$W/again" 2>&1; echo "RC $? again alone $f"; done
exit $all
