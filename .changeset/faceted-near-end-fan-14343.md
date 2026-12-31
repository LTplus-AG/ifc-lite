---
"@ifc-lite/wasm": patch
---

Faceted B-rep convex faces now pick a non-flat fan root when vertex 0 sits on a straight edge with a near-end corner, keeping closed solids watertight across all loop starts and tilted placements (#14343).
