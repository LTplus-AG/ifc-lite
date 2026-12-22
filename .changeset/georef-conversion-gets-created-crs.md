---
"@ifc-lite/export": patch
---

Adding a CRS to a file whose `IfcMapConversion` has none links that conversion to the new `IfcProjectedCRS`. Before, the conversion stayed without a CRS, and an edit of both added a second conversion (#14602).
