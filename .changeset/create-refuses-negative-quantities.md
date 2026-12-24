---
"@ifc-lite/create": major
"@ifc-lite/cli": minor
---

`addIfcElementQuantity` refuses a negative length, area, volume, count, weight or time, which the IFC schemas forbid. The error names the quantity, and nothing of its set stays in the file. A call that writes a negative quantity today now throws. `IfcQuantityNumber`, which IFC4X3 adds, can still be negative. This also applies to `ifc-lite create --qset`.
