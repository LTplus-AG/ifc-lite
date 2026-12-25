---
"@ifc-lite/export": patch
---

Preserve `Description`, `ObjectType`, `Tag`, and `LongName` from STEP models (including session edits and `changesOnly` removals) in IFC5 (IFCX) export, and export property sets owned by `IfcTypeObject` via `HasPropertySets` when type objects are included.
