---
"@ifc-lite/renderer": patch
---

Replace the O(n) `Array.filter` scan in `DrawGroups.leave` with an indexed O(1) swap-remove so draw-group membership removal under `GpuInstancePool` scales linearly with group size instead of quadratically, releasing each group's index map when it empties.
