---
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": minor
"@ifc-lite/renderer": minor
---

A very large IFC file whose placements do not reflect where its geometry sits (such as origin-placed city models) now opens and responds to Home framed on the whole model instead of an empty view around the origin.

The streaming scanner now reads point lists of supported face sets (`IfcTriangulatedFaceSet`, `IfcTriangulatedIrregularNetwork`, and `IfcPolygonalFaceSet`) and transforms their bounds through each product's placement. When more than one in ten resolved products has a bounding box that extends over 16 m from its placement, the opening view, Home bounds, and displaced tile bounds use those drawn extents while keeping existing tile assignment, streaming scan order, and tile streaming unchanged. Models below or at that threshold keep their existing bounds and tiles. Files cached with manifest version 10 or earlier are scanned once more to store the drawn bounds in version 11. The coarse preview now stays visible until a detailed tile can be drawn in its place when there is room for both, so the model no longer goes blank during the handoff.

`UnboundedStreamScanner` exposes a new `prodPoints` column (`first, min, max` per product in file units, `NaN` when unavailable). The `pendingPoints` column and `resolveLateProducts()` preserve the first point and bounds when a parent placement is found in a different scan window. `UnboundedTileLayer.setHlodBoxes()` accepts an optional `modelBounds` argument included by `getBounds()` and preserved across stand-in proxy updates.
