---
"@ifc-lite/data": minor
"@ifc-lite/ifcx": minor
"@ifc-lite/export": patch
"@ifc-lite/mutations": minor
"@ifc-lite/mcp": patch
"@ifc-lite/parser": patch
---

IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` and the MCP draft layer tools refuse to change it, and an IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type.
