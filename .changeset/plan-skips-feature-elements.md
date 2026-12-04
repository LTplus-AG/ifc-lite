---
"@ifc-lite/drawing-2d": patch
---

`generateFloorPlan`, `generateSection` and `Drawing2DGenerator` no longer cut `IfcOpeningElement`, `IfcVoidingFeature` and the other `IfcFeatureElement` types. Before, a headless plan (`generateFloorPlan` then `exportToSVG` or `exportToDXF`) drew a solid outline around every opening, because only the viewer hid them. The cut and occlusion stages now skip the same type family the projection stage already skipped; doors and windows still draw their plan symbols.
