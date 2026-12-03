---
"@ifc-lite/drawing-2d": patch
"@ifc-lite/georef-check": patch
"@ifc-lite/viewer": patch
---

A plan on a drawing sheet now prints its north arrow turned to the model's IfcGeometricRepresentationContext TrueNorth, in the on-screen preview and in the exported SVG/PDF alike (AC20-FZK-Haus, TrueNorth (0.766, 0.643), prints 50 degrees clockwise instead of 0). A model without TrueNorth still prints 0, sections and elevations keep the stored arrow, and a rotation set on the sheet's north arrow is kept. `northArrowRotationFromTrueNorth` and `resolveNorthArrow` are new in `@ifc-lite/drawing-2d`, `readModelTrueNorth` in `@ifc-lite/georef-check`, and `NorthArrowConfig` gains an optional `rotationManual`.
