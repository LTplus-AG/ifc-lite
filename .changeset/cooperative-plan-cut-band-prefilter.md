---
"@ifc-lite/drawing-2d": patch
---

Skip out-of-band meshes before edge extraction in `ProjectionCollector.add` so multi-storey plans avoid tessellating silhouettes for storeys outside the projection window.
