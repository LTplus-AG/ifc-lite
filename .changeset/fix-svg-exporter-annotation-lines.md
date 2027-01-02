---
"@ifc-lite/drawing-2d": patch
---

`SVGExporter.export` previously dropped `annotation` lines (such as `IfcAnnotation` curves or generated hatch lines) and visible `hidden`-category lines from `Drawing2D.lines`, while `DXFExporter.export` wrote them. SVG export now renders `annotation` lines in an `annotation-lines` layer and routes `hidden`-category lines into `hidden-lines` when hidden lines are enabled, matching DXF export (and DXF omits `hidden`-category lines too when `showHiddenLines` is false).
