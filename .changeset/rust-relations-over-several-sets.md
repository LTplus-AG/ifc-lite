---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

The Rust mutation-log writer now handles edits to an `IfcRelDefinesByProperties` that connects objects to several property or quantity sets. The edited object keeps the unaffected sets and other objects keep their original sets. IFC4 and IFC4X3 exports write edited relations with several sets as `IFCPROPERTYSETDEFINITIONSET`. Conversion to IFC2X3 writes one set per relation.

IFC2X3 exports now join new relations in write order and warn when a merge discards edits to `GlobalId` or `OwnerHistory`.
