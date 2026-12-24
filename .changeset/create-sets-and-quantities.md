---
"@ifc-lite/create": major
"@ifc-lite/cli": minor
---

Refuse sets and quantities that would make an IFC file invalid, and leave nothing of them behind.

Breaking are these refusals, which now throw:

- `addIfcElementQuantity` refuses a negative length, area, volume, count, weight or time, which the IFC schemas forbid. The error names the quantity. `IfcQuantityNumber`, which IFC4X3 adds, can still be negative. This also applies to `ifc-lite create --qset`.
- An IFC4X3 cost count, and an `IfcInteger` or IFC4X3 `IfcCountMeasure` cost value, from 1e21 on is refused. It was written as `1e+21`, which is not a valid number in a STEP file.

Fixed:

- A property or quantity set without a name, or for which no valid GlobalId can be made, no longer leaves its values in the file. A missing name now gives an error that says so.
- Changing a wall's height calculates the right net area and volume when its quantity set was deleted and written again. The new values were read in the unit of the deleted set.
- Splitting an element reads its quantities from the file twice instead of four times.
