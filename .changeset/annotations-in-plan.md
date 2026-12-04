---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/wasm": minor
"@ifc-lite/server-client": minor
---

Add `Drawing2D.annotationTexts`, a channel for authored `IfcAnnotation` text (content, height, baseline direction and box alignment). `exportToSVG` writes it as the `annotation-text` layer and `exportToDXF` as TEXT on `IFC-ANNOTATION-TEXT`; `createAnnotationTextLayer` is the shared SVG writer. The viewer fills the channel from the labels the drawing canvas already paints, so its SVG and DXF exports now carry them.
Add `Drawing2D.annotationFills`, a channel for authored `IfcAnnotationFillArea` regions: an outer boundary with its holes and a style that is a solid colour, hatch lines (angle and spacing) or none. `exportToSVG` writes it as the `annotation-fill` layer (a hatch is one path filled by a pattern) and `exportToDXF` as closed polylines on `IFC-ANNOTATION-FILL`; `createAnnotationFillLayer` is the shared SVG writer. The viewer fills the channel from the regions the drawing canvas already paints.

The symbolic extraction now says what a fill's style is: `SymbolicFillArea.style` is `none` (no usable `IfcFillAreaStyle`, drawn as its outline), `solid` (an `IfcColourRgb` or `IfcDraughtingPreDefinedColour`, pure black included) or `hatch` (`IfcFillAreaStyleHatching`, with its angle in radians in the plan frame of the ring, the perpendicular line spacing in metres and the line colour). A hatched fill used to arrive as opaque black and a deliberate solid black was indistinguishable from no style. The wasm `SymbolicFillArea` gains `hasSolid`.
