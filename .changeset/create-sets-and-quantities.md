---
"@ifc-lite/create": major
---

Leave nothing of a refused set behind, and refuse whole numbers a STEP file cannot hold.

- A property or quantity set without a name, or for which no valid GlobalId can be made, no longer leaves its values in the file. A missing name now gives an error that says so.
- An IFC4X3 cost count, and an `IfcInteger` or IFC4X3 `IfcCountMeasure` cost value, from 1e21 on now gives an error. It was written as `1e+21`, which is not a valid number in a STEP file.
  **Breaking:** `addIfcCostValue`, `addIfcMeasureWithUnit`, `addIfcPhysicalQuantity`, `addCostValueToStore` and `addCostQuantityToStore` throw for such a value. If you need one that large, write a cost value or a measure as `IfcReal` and an IFC4X3 quantity as `IfcQuantityNumber`; both take it. All smaller values work as before.
- Changing a wall's height calculates the right net area and volume when its quantity set was deleted and written again. The new values were read in the unit of the deleted set.
- Splitting an element reads its quantities from the file fewer times.
