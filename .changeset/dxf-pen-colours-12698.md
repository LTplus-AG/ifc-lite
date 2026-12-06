---
"@ifc-lite/drawing-2d": minor
---

Add the `plotPenColors` option to DXF export. It assigns a distinct AutoCAD Color Index to each drawing pen so a CTB plot style table can reproduce its weight. The viewer uses plot pens for DXF downloads. Library calls continue to use the drawing's appearance colours by default. Both modes emit DXF R12 (#12698).
