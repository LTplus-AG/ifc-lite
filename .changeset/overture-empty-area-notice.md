---
"@ifc-lite/site-context": minor
"@ifc-lite/viewer": patch
---

`readOvertureFootprints` now resolves with an explicit empty building footprint result carrying structured diagnostics (`overture-buildings-empty`, or `overture-buildings-underground-only` with `count`) when Overture Maps lists no above-ground buildings in the requested area instead of throwing an exception, and `contextSnapshotFromFootprintIntermediate` validates empty-feature snapshots and rejects invalid diagnostic counts. In the viewer, handled empty Overture areas complete cleanly in the activity tray with `published = false` and show a localized inline notice scoped to the requesting anchor without reporting an error or hiding a retained buildings layer (#15131).
