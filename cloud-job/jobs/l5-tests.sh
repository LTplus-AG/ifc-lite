# l5-tests.sh <file under apps/viewer>...: runs each named viewer test file, counts per file, text of each failure
H=$(cd "$(dirname "$0")" && pwd); cd "${VD:-apps/viewer}" || exit 1; all=0
run() { local o="$TMPDIR/$(echo "$1" | tr / _).tap"
  node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$1" > "$o" 2>&1; echo $? > "$o.rc"; }
for f in "$@"; do [ -f "$f" ] || { echo "RC MISSING FILE $f"; all=1; }; done
export -f run; printf '%s\0' "$@" | xargs -0 -P${PAR:-4} -I{} bash -c 'run "$1"' _ {}
for f in "$@"; do o="$TMPDIR/$(echo "$f" | tr / _).tap"; r=$(cat "$o.rc"); [ "$r" = 0 ] || all=1
  echo "RC $r $(basename "$f") $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' "$o" | tr -d '#\n')"; done
if [ -n "$BRIEF" ]; then for f in "$@"; do grep -aE '^ *not ok ' "$TMPDIR/$(echo "$f" | tr / _).tap" | sed -E 's/^ *not ok [0-9]+ - //' | cut -c1-150 | head -4 | sed "s|^|RC   red $(basename "$f"): |"; done; exit $all; fi
for f in "$@"; do node "$H/l5-tap.mjs" "$TMPDIR/$(echo "$f" | tr / _).tap"; done
exit $all
