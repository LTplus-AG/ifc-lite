---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
---

The drawing panel's DXF export now writes the markups its SVG export draws: polygon areas (outline and area label) on `MARKUP-AREA`, text boxes (border and lines) on `MARKUP-TEXT`, and revision clouds (scalloped border and label) on `MARKUP-CLOUD`. Text heights match the SVG at the drawing scale, and the points go through the same transform as the cut. The DXF export no longer warns that these markups are left out. Box backgrounds and area tints are not written, and the area outline uses the standard DASHED linetype rather than the SVG's paper-sized dashes.

`exportToDXF` gains `DXFText.color` and `DXFPolylineLayer.colors` for per-entity colours, and `DXFPolylineLayer.dashed`. The new `dxfPaperAxes(plane, coordinateTransform)` gives paper right and down in drawing space, and the output scale along each, for laying out paper-relative content in a DXF.
