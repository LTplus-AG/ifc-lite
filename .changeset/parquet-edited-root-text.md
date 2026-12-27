---
"@ifc-lite/export": patch
---

When you pass a mutation view to `ParquetExporter`, the entities table now
reflects edits to `GlobalId`, `Name`, `Description` and `ObjectType` on file
elements and newly created elements. Literal text such as `#12` and `'A'`
keeps its punctuation.
