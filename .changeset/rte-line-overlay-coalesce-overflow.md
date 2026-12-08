---
"@ifc-lite/renderer": patch
---

Coalesce spatially nearby RTE line overlay partitions within the ±8,192 m precision envelope in `WorldLineBuffer.upload` and lazily allocate a per-channel overflow uniform buffer for draws beyond the 256-slot shared uniform range so overlays with >256 anchors no longer throw `RangeError` (#13050).
