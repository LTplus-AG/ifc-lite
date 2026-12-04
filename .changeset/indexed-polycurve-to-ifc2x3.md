---
"@ifc-lite/export": patch
---

Convert indexed poly curves when exporting an IFC4 or IFC4X3 model to IFC2X3. An IfcIndexedPolyCurve whose Segments are absent or only IfcLineIndex is written as an IfcPolyline of IfcCartesianPoint, 2D or 3D as its point list is, with one shared point per index used and the point list omitted once nothing else names it. A curve with an IfcArcIndex segment has no exact IFC2X3 polyline and is refused with that reason. The export no longer refuses line-only curves, and neither does the conversion loss preview that `ifc-lite convert` and the MCP tools check first; it reports a curve's `SelfIntersect` flag or a point list's `TagList` as lost when one was set.
