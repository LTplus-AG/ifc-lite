---
"@ifc-lite/parser": minor
---

Export `extractRelFast`, which reads the relating and related entities of one relationship record from its bytes, and the type `RelatedLookup`, the lookup that `resolveOwningIfcProjectId` takes. With both, a reader that holds only the relationships of a file can tell which project owns an element.
