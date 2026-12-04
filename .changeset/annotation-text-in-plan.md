---
"@ifc-lite/drawing-2d": minor
---

Add `Drawing2D.annotationTexts`, a channel for authored `IfcAnnotation` text (content, height, baseline direction and box alignment). `exportToSVG` writes it as the `annotation-text` layer and `exportToDXF` as TEXT on `IFC-ANNOTATION-TEXT`; `createAnnotationTextLayer` is the shared SVG writer. The viewer fills the channel from the labels the drawing canvas already paints, so its SVG and DXF exports now carry them.
