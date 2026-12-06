---
"@ifc-lite/drawing-2d": patch
---

`exportToSVG` and `exportPolygonsToSVG` no longer draw a second set of explicit hatch lines on top of a cut polygon that is already filled by its hatch pattern. Each patterned polygon is now hatched once, by the `<pattern>` fill. `generateHatching` and DXF export are unchanged.
