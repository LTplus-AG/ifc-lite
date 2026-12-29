---
"@ifc-lite/wasm": minor
---

Elements whose swept area is an `IfcEllipseProfileDef`, `IfcTrapeziumProfileDef`, `IfcCenterLineProfileDef` or, in IFC2X3, an `IfcCraneRailAShapeProfileDef` or `IfcCraneRailFShapeProfileDef` now get a mesh. Before, they were missing from the model. A centre line becomes a band as wide as its thickness, with square ends and mitred corners. Where it crosses itself, the overlap counts once.
