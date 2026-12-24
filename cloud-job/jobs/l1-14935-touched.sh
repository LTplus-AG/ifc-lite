# Tests of the touched area of e57c3c9448 (#14935), then the red proof of its new tests.
. "$HERE/jobs/l1-lib.sh"
M=4ac5bb01bda6775d398ff47dfcc04359cc479e68; V=apps/viewer/src
T="src/components/viewer/exploded-arrivals.test.tsx src/lib/held-lift.test.ts src/hooks/ingest/federationAlign.test.ts src/hooks/useIfcCache.fullhash.test.tsx src/lib/collab/geometry-sync.test.ts src/lib/geometry-backing/generation-replay.test.ts src/store/slices/mutationSlice.duplicate-copy.test.ts"
all touched '[eE]xploded|held-lift|[lL]evel-?([dD]isplay|[aA]rrival|[sS]hift)|components/viewer/(use)?([gG]eometry-?[sS]treaming|[mM]esh|[pP]lacement|streaming)|hooks/ingest/federation|hooks/useIfc(Cache|Federation)|lib/(collab/geometry|geometry-backing/|model-placement/|appearance/)|slices/(data|mutation)'
# The record of the lift off, as in tests/evidence/viewer-14935-held-lift
git apply -R tests/evidence/viewer-14935-held-lift/viewer-14935-held-lift.oracle.patch && each norecord $T
git checkout -q HEAD -- apps
# Every changed source file as on main; new files and the tests stay
git cat-file -e $M^{commit} 2>/dev/null || git fetch -q origin $M
git checkout -q $M -- $(git diff --name-only --diff-filter=M $M HEAD -- $V | grep -v '\.test\.') && each oldsource $T
git checkout -q HEAD -- apps; each greenagain $T; echo "RC changed files left: $(git status --short | wc -l)"
