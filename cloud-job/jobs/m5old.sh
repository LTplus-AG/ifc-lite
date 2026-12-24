# Red proof for the fixes before 8d2feb0a07. Each round: the tests of one commit on the source from before it.
HEAD0=$(git rev-parse HEAD)
sum() { grep -aE '^ *Tests +[0-9]|^. (pass|fail|skipped) [0-9]' "$TMPDIR/$1" | tr -s ' ' | tr '\n' ' ' | cut -c1-120; }
bad() { grep -aE '^ *(×|✖) |AssertionError|SyntaxError|ERR_|TypeError' "$TMPDIR/$1" | sed 's/^ */RC - red: /' | cut -c1-210 | awk '!s[$0]++' | head -${2:-14}; }
vit() { ( cd "packages/$1" && shift && pnpm exec vitest run --maxWorkers=2 "$@" ); }
vw() { VIEWER_TEST_CONCURRENCY=2 TEST_PATTERN="$1" pnpm --filter @ifc-lite/viewer test; }
run() { n=$1; shift; "$@" > "$TMPDIR/$n" 2>&1; rc=$?; echo "RC $rc $n $(sum $n)"; [ $rc = 0 ] || bad $n; }
build() { for p in "$@"; do pnpm --filter "@ifc-lite/$p" run build > "$TMPDIR/build-$p" 2>&1 || { echo "RC 1 build $p"; tail -3 "$TMPDIR/build-$p" | cut -c1-200; }; done; }
# old <tests from> <source from>: every file that is no test or test helper goes back to <source from>
old() { git checkout -q -f "$1" -- packages apps || echo "RC 1 checkout $1"
  git diff --name-status "$2" "$1" -- packages apps | grep -v '\.test\.\|/test/' | while read -r s f; do
    if [ "$s" = A ]; then rm -f "$f"; else git checkout -q "$2" -- "$f"; fi; done; }
back() { git reset -q --hard "$HEAD0"; }
VT='georef-export-sources|georef-export-units|georef-export-roundtrip|georef-map-unit|epsg-map-unit|map-axis-direction|georef-position-completion|georef-edit-fields|GeoreferencingPanel|adapters/placement'

echo "RC - == with every fix"
run HEAD-site vit site-context browser-direct
run HEAD-check vit georef-check diagnose
run HEAD-parser vit parser map-axis-pair
run HEAD-export vit export step-georef
run HEAD-viewer vw "$VT"

echo "RC - == without #14828"
git checkout -q 55c9ad68201~1 -- packages/site-context/src/providers/mapterhorn.ts; run OLD-14828 vit site-context browser-direct; back
echo "RC - == without #14852"
git diff 2418dcd7acb~1 2418dcd7acb -- packages/export/src/step-georeferencing.ts | git apply -R || echo "RC 1 patch"; run OLD-14852 vit export step-georeferencing; back
echo "RC - == without #14849"
old 45a1cb02c75 45a1cb02c75~1; build parser georef-check; run OLD-14849-check vit georef-check diagnose; run OLD-14849-viewer vw 'map-axis-direction|georef-position-completion'; back
echo "RC - == without #14848"
old f880d638195 f880d638195~1; build parser; run OLD-14848-viewer vw 'georef-position-completion|adapters/placement'; back
echo "RC - == without #14602 and #14603 (base of the branch)"
old 6eb43fdb371 d8ada84cee8; build parser export; run OLD-base-export vit export step-georef; run OLD-base-viewer vw 'georef-export|georef-map-unit|epsg-map-unit|georef-edit-fields|GeoreferencingPanel'; back
git status --short | head -5
exit 0
