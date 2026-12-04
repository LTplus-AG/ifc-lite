---
"@ifc-lite/export": minor
"@ifc-lite/mcp": patch
---

Convert indexed poly curves when exporting an IFC4 or IFC4X3 model to IFC2X3. An IfcIndexedPolyCurve whose Segments are absent or only IfcLineIndex is written as an IfcPolyline of IfcCartesianPoint, 2D or 3D as its point list is, with one shared point per index used and the point list omitted once nothing else names it. A curve with an IfcArcIndex segment has no exact IFC2X3 polyline and is refused with that reason. The export warnings, and the conversion loss preview that `ifc-lite convert` and the MCP tools check first, say how many curves became polylines and name any `SelfIntersect` flag or point-list `TagList` dropped. The loss report lists curves written with nothing lost in a new `converted` field, which `hasLoss` ignores; MCP `model_convert` returns them in a `converted` field beside `lossReport`. `analyzeConversionLoss` takes `{ sourcePrePasses: false }` for an export that runs no source pre-pass; MCP `model_merge` passes it, so a merge still refuses these curves up front rather than partway through.
