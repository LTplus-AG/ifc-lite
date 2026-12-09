---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
---

Label `IfcAnnotation` DIMENSION lines with their length in the 2D drawing, SVG, DXF and PDF. Bonsai writes a dimension as a bare curve and computes the value when it draws; ifc-lite now does the same: each segment gets the distance between its points in the project length unit (whole millimetres for a mm project, `4.262` for metres), placed above the middle of the line and turned to read along it, through the same layout as the drawing's own dimensions. `exportToDXF`'s `dimensions` entries take `labelOnly` to write the text without redrawing the line.
