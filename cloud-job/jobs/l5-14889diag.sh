#!/bin/bash
# #14889 with its fix: types, then its ten test files, with the text of each failure
H=$(cd "$(dirname "$0")" && pwd)
printf '%s\n' "pnpm --filter @ifc-lite/viewer typecheck" "cd apps/viewer && node ../../scripts/typecheck-tests.mjs" > "$TMPDIR/types.list"
PAR=2 bash "$H/l5-tests.sh" src/hooks/useIfcFederation.savedHeading.test.tsx src/components/viewer/placement/LocalTab.twoPointAlign.test.tsx src/lib/agent-tools/operations/authoring-writes.test.ts src/lib/model-placement/history-locks.test.ts src/components/viewer/useModelPlacementPersistence.savedFrames.test.tsx src/components/viewer/useModelPlacementPersistence.test.tsx src/lib/model-placement/placement-frame-key-rtc.test.ts src/lib/model-placement/persistence.test.ts src/lib/model-placement/manifest.test.ts src/hooks/ingest/federationRtcRebase.test.ts
bash "$H/l5-cmds.sh" "$TMPDIR/types.list" 2
