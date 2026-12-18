---
"@ifc-lite/wasm": patch
---

Property and quantity sets with one dangling member reference now keep their resolvable members in data exports instead of disappearing. Empty enumerated and list property values export as absent instead of an empty string, typed values such as `IFCLABEL($)` no longer render as internal debug text, and property references to classes removed in IFC4X3 (for example `IfcDoorStyle`) now show the target's name.
