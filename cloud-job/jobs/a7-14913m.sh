# Targeted tests, type check and lint of the touched files, then the new tests against the old production code.
. "$HERE/jobs/a7-lib.sh"
H=$(git rev-parse HEAD); B=$(git rev-parse "$H~1"); git cat-file -e "$B:package.json" 2>/dev/null || git fetch -q --deepen=5 origin "$H"
pnpm --filter @ifc-lite/viewer exec tsc --noEmit > /tmp/tsc.log 2>&1; echo "MUT tsc: rc=$?"; grep "error TS" /tmp/tsc.log | cut -c1-230 | head -12 | sed "s/^/MUT tsc: /"
cd apps/viewer; S=src/store/slices; A=src/hooks/useIfcFederation.alignedParts.test.tsx
T base $A src/hooks/ingest/federationRealign.test.ts src/hooks/ingest/ifcVerticalDeclarations.test.ts src/hooks/ingest/ifcGeorefAssumptions.test.ts src/components/viewer/useModelRotationSync.test.ts src/lib/model-placement/realignment-frame.test.ts src/lib/remesh/*.test.ts $S/data-mesh-replace.test.ts $S/mutation-*.test.ts $S/mutation-*.test.tsx $S/mutationSlice*.test.ts src/lib/model-placement/move-element.test.ts src/lib/model-placement/settle-moves.test.tsx
old() { git checkout -q "$B" -- "$@" && git diff --cached --stat | tail -1; }
back() { git checkout -q "$H" -- .; }
old $S/mutation-rotate-entity.ts $S/mutation-placement-rooms.ts $S/mutationSlice.placementActions.ts; T oldturn $A; back
old $S/mutationSlice.duplicate.ts $S/mutationSlice.geometryTypes.ts; T oldcopy $A; back
old src/lib/remesh/remesh-service.ts; T oldmesh $A src/lib/remesh/remesh-service.test.ts; back
old $S/data-mesh-replace.ts; T oldqueue $A $S/data-mesh-replace.test.ts; back
old $S/mutation-room-history.ts; T oldhistory $S/mutation-room-history.publish-move.test.ts; back
old src/hooks/ingest/modelFinalize.ts; T oldloading $A; back
echo "MUT end: $(git status --short | wc -l) files changed"
