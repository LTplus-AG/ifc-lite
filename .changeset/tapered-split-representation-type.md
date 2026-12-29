---
"@ifc-lite/create": patch
---

Splitting a tapered beam, column or member now writes the added piece with the representation type `AdvancedSweptSolid`. It was written as `SweptSolid`, which IFC4 and IFC4X3 do not allow for tapered solids. The shape does not change.
