---
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": minor
"@ifc-lite/renderer": minor
---

A very large IFC file whose objects all have the same placement is now shown where its objects really are (#14545). Some writers, such as the one of the city model Manhattan-V2, put all objects at the origin and the real place into the coordinates. The streaming viewer (files from 500 MiB) sorts objects into tiles by their place and loads the tiles that matter most for the view. With every object at the origin it could not tell near from far, so it loaded the first objects of the file, wherever they were.

The scan now also reads the coordinates of triangulated and polygonal face sets. When more than one in ten objects of a file is more than 16 m away from its placement, the tiles follow the coordinates. The first view and Home then show the whole model. Objects of 1,000 m or more, such as roads, rivers and terrain, get tiles of their own. Files of widely spread objects no longer get a tile for nearly every object: where the usual grid would need more than four times the tiles that full ones would, neighbouring cells are joined. Files that already work, such as Revit and Archicad exports of a building, keep exactly the tiles they had.

In such a city model the viewer shows more of what is near and large in the picture. The number of objects shown in all is smaller, since what is near usually has more detail and the GPU memory for tiles is the same. No plain boxes stand in for joined tiles that are not loaded. Files opened before are scanned again once.

`UnboundedStreamScanner` has a new column `prodPoints`: the first point of each product and the box around its points, through its placement. `UnboundedTileLayer.setHlodBoxes()` takes the box of the whole model as an optional third argument, and `getBounds()` includes it.
