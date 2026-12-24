# l5-size.sh <main commit> [package suite]...: the suites, then the viewer build and its startup size here and on main
M=$1; shift; OWN=$(git rev-parse HEAD); bad=0
for p in "$@"; do pnpm --filter "@ifc-lite/$p" test > "$TMPDIR/$p" 2>&1; r=$?; [ $r = 0 ] || bad=1
  echo "RC $r suite $p $(sed -E "s/$(printf '\033')\[[0-9;]*m//g" "$TMPDIR/$p" | grep -aE '^ *Tests ' | tr -s ' ')"; [ $r = 0 ] || grep -aE -A8 'FAIL|AssertionError' "$TMPDIR/$p" | head -40 | sed 's/^/RC /'; done
size() { pnpm --filter @ifc-lite/viewer run build > "$TMPDIR/build-$1" 2>&1; local r=$?; echo "RC $r viewer build $1"; [ $r = 0 ] || { bad=1; tail -12 "$TMPDIR/build-$1" | sed 's/^/RC /'; }
  grep -aiE 'refusals' "$TMPDIR/build-$1" | head -3 | sed 's/^/RC /'
  node scripts/perf-ratchet/measure-bundle.mjs --out "$TMPDIR/size-$1.json" > "$TMPDIR/m-$1" 2>&1 || { bad=1; tail -4 "$TMPDIR/m-$1" | sed 's/^/RC /'; }
  node -e 'const t=require("fs").readFileSync(process.argv[1],"utf8");for(const m of t.matchAll(/"(viewer-[a-z-]*js-bytes)"[\s\S]{0,200}?(\d{2,})/g))console.log("RC size '"$1"' "+m[1]+" "+m[2])' "$TMPDIR/size-$1.json"; }
size own
C=packages/tiles3d/src/metadata-wasm/ifc_lite_context_bg.wasm; D=packages/tiles3d/dist/metadata-wasm
git checkout -q --detach "$M" && CI=true pnpm install --frozen-lockfile > "$TMPDIR/i" 2>&1 && pnpm exec turbo run build --filter='./packages/*' --concurrency=4 --output-logs=errors-only > "$TMPDIR/b" 2>&1 || { echo "RC main did not build"; tail -5 "$TMPDIR/b"; exit 1; }
[ -s "$C" ] && mkdir -p "$D" && cp "$C" "$D/"
size main; git checkout -q --detach "$OWN"; exit $bad
