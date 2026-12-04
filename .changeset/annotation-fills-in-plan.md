---
"@ifc-lite/drawing-2d": minor
---

Add `Drawing2D.annotationFills`, a channel for authored `IfcAnnotationFillArea` regions: an outer boundary with its holes and a style that is a solid colour, hatch lines (angle and spacing) or none. `exportToSVG` writes it as the `annotation-fill` layer (a hatch is one path filled by a pattern) and `exportToDXF` as closed polylines on `IFC-ANNOTATION-FILL`; `createAnnotationFillLayer` is the shared SVG writer. The viewer fills the channel from the regions the drawing canvas already paints, and a fill without a style is now drawn as its outline instead of an opaque black area.
