---
"@ifc-lite/create": patch
---

Moving an element to another storey, when its containment relationship also lists other elements, now exports the split-off `IfcRelContainedInSpatialStructure` with its OwnerHistory as an entity reference (`#12`). It was written as the integer `12`, which IfcOpenShell rejects as not an `IfcOwnerHistory`. Relationships that move whole were not affected.
