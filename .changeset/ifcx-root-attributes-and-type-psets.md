---
"@ifc-lite/export": patch
---

Preserve `Description`, `ObjectType`, `Tag`, and `LongName` from STEP models (including session edits and `changesOnly` removals) in IFC5 (IFCX) export, write an empty `Name` when the session clears it and keep that empty Name on a later export, keep a flat root value that is not text as a property without overwriting an edited Name, apply a later `IFC Properties` set write over an earlier attribute edit, and export property sets owned by `IfcTypeObject` via `HasPropertySets` when type objects are included.
