---
"@ifc-lite/drawing-2d": patch
---

`exportToDXF` no longer writes the same geometry twice. A cut polygon ring whose every edge is already an `IFC-CUT` `LINE` is not repeated as an `IFC-FILL` polyline, and a `LINE` identical to one already written on the same layer with the same colour (either direction, at the written precision) is written once. Rings that only partly overlap cut lines are unchanged.
