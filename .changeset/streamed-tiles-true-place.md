---
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": minor
"@ifc-lite/renderer": minor
---

A very large IFC file whose placements do not reflect where its geometry sits, such as a city model with every object at the origin, now opens framed on the whole model, responds to Home, and shows the detailed objects around the camera. Until now it opened to an empty view around the origin and always loaded the same tiles.

The streaming scanner reads the point lists of `IfcTriangulatedFaceSet`, `IfcTriangulatedIrregularNetwork` and `IfcPolygonalFaceSet` and transforms their bounds through each product's placement. When more than one in ten resolved products has a bounding box that extends over 16 m from its placement, the opening view and Home use the drawn bounds, and neighbouring products share a tile that has the bounds of what it draws. Other models keep their bounds and tiles.

When the graphics memory cannot hold every detailed tile, the tiles in the picture now come before all others, and each counts by the part of it that the picture shows. Until now a tile that is kilometres long could keep out small ones that were entirely in the picture. Tiles outside the picture only use memory that is left, so they no longer take turns while the camera moves.

The coarse preview stays visible until a detailed tile can be drawn in its place when there is room for both. All files cached for streaming are scanned once more when they are opened again (manifest version 12).

`UnboundedStreamScanner` exposes a new `prodPoints` column (`first, min, max` per product in file units, `NaN` when unavailable). The `pendingPoints` column and `resolveLateProducts()` preserve the first point and bounds when a parent placement is found in a different scan window. `UnboundedTileLayer.setHlodBoxes()` accepts an optional `modelBounds` argument included by `getBounds()` and preserved across stand-in proxy updates.
