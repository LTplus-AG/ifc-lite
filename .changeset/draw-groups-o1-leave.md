---
"@ifc-lite/renderer": patch
---

Replace the O(n) `Array.filter` scan in `DrawGroups.leave` with an indexed O(1) swap-remove so removing or clearing large instanced models under `GpuInstancePool` scales linearly with template count instead of quadratically.
