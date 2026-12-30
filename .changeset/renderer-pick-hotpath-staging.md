---
"@ifc-lite/renderer": patch
---

Consolidate flat-mesh GPU pick uniform and ID uploads into reusable staging buffers, eliminate per-triangle vector allocations in CPU triangle raycasting, and remove per-call array allocations in lane-pick bounds checks while keeping picking results identical.
