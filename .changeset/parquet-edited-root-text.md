---
"@ifc-lite/export": patch
---

When you pass a mutation view to `ParquetExporter`, the entities table now
reflects edits to `GlobalId`, `Name`, `Description` and `ObjectType` on file
elements and newly created elements. Literal text keeps its leading hash
signs and apostrophes.
