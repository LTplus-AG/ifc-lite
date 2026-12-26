---
"@ifc-lite/spatial": patch
---

Reduce temporary allocations and repeated bounds checks during BVH queries. Frustum culling projects box corners directly, and raycasts reuse the same inverse direction throughout the tree.
