---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Property and quantity sets with one dangling member reference now keep their resolvable members in data exports instead of disappearing. Empty enumerated and list property values export as absent instead of an empty string, typed values such as `IFCLABEL($)` no longer render as internal debug text, and property references to classes removed in IFC4X3 (for example `IfcDoorStyle`) now show the target's name.

The server's data model also resolves classification and document associations by target type: a classification association that points directly at an `IfcClassification` now reports its name, and a target of any other type no longer reads unrelated fields. Unnamed quantity sets are kept. The data-model cache moves to `v11`, so tables cached before this change are rebuilt on the next request.
