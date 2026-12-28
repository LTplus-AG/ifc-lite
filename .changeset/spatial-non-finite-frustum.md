---
"@ifc-lite/spatial": patch
---

Exclude non-finite bounds during spatial index construction and allow `BVH.queryFrustum` to descend through internal nodes with infinite extents so a single infinite vertex or box cannot hide finite siblings from frustum queries.
