---
"@ifc-lite/wasm": patch
"@ifc-lite/create": patch
---

Read `IfcGridAxis` curves written as `IfcIndexedPolyCurve`, the form Revit's IFC4 export uses. `parseGridAxes`, `parseGridLines`, `parseSymbolicRepresentations` and `extractGridAxesForStorey` previously skipped these axes, so such a model showed no grid.
