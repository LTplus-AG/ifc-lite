---
"@ifc-lite/create": major
"@ifc-lite/cli": minor
---

`addIfcElementQuantity` (and `ifc-lite create --qset`) now refuses a negative length, area, volume, count, weight or time, which the IFC schemas forbid. On refusal it throws before adding the set, so nothing of the set stays in the file; IFC4X3 `IfcQuantityNumber` may still be negative.

Error message: `Quantity 'NetVolume': -1 is negative, and IfcQuantityVolume must be at least 0`

Migration (`@ifc-lite/create` 11 → 12): validate physical quantities are `>= 0` and omit unknown/sentinel values instead of passing `-1` (or use `IfcQuantityNumber` in IFC4X3 for signed dimensionless values):

```ts
const quantities = raw.filter((q) => q.Kind === 'IfcQuantityNumber' || q.Value >= 0);
if (quantities.length > 0) {
  creator.addIfcElementQuantity(wallId, { Name: 'BaseQuantities', Quantities: quantities });
}
```
