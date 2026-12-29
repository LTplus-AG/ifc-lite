---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

IFC4x3 swept area solids (`IfcFixedReferenceSweptAreaSolid`, `IfcSurfaceCurveSweptAreaSolid`) read an `IfcLengthMeasure` in `StartParam` or `EndParam` as a length along the directrix. It was read as the curve's own parameter: on a 10 m polyline edge, 2 m to 8 m came out empty. Parameters keep their meaning, also beside a length.

A whole `IfcEllipse` used as a directrix keeps its place in 3D and its last interval. It was drawn flat at z = 0 with a gap.
