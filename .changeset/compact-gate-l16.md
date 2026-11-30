---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Compact geometry (`?compactGeom`) no longer depends on when the quantized pipeline probe resolves. A mesh the 1 mm lattice would crumple is now routed to its own f32 bucket while the probe is still pending, as it is after the probe, so a first load (whose probe usually resolves mid-stream) builds the same buckets as a reopen and its compact pages stay paged instead of being decoded beside those meshes. After a GPU device loss, compact pages that a stream end had already judged come back with that judgment: an edit since (a recolour, a move) no longer decodes the rest of its group on the new device.

Viewer: a reopen no longer keeps the previous model in memory after a GPU device recovery (the instanced-shard drain's listener held the geometry of the recovery's render) and the export commands no longer hold the previous models and data store themselves. A closed command palette still keeps its open-time render, so an export started from the palette can still keep the previous model until the palette is opened again.
