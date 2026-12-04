---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
---

Add `resolveDrawingPen`, one pen table (width and dash in print millimetres, per line category and IFC type) that the viewer canvas, plain SVG, sheet SVG and PDF writers now share. A hidden line now has the same 2 mm dash and 1 mm gap in every writer, and per-type weights such as a 0.7 mm wall cut apply in the viewer exports as they already did in headless SVG and DXF export.
