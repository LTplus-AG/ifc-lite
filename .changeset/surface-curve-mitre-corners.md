---
"@ifc-lite/wasm": patch
---

`IfcSurfaceCurveSweptAreaSolid` and `IfcFixedReferenceSweptAreaSolid` along an `IfcPolyline` now mitre each corner, the closing corner of a closed outline included, as IfcOpenShell does. Before, the section was only turned onto the corner bisector, so every sharp corner narrowed the solid, and a straight leg between two corners came out narrower along its whole length. Curved directrices are unchanged.
