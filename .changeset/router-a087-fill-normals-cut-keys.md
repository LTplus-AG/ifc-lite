---
"@ifc-lite/wasm": patch
---

Concave `IfcAnnotationFillArea` fills now carry normals that face their own triangles. Before, the normal could point to the back of the fill, so it was lit from behind. Meshes reused through the shared item cache are now keyed by the small-cut setting too. A Boolean item meshed with `setSkipSmallCuts(true)` is no longer reused after the setting is switched off, or the other way round. Geometry diagnostics no longer count a product with an empty failure list as a failing product.
