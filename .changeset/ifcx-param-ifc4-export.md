---
'@ifc-lite/create': minor
'@ifc-lite/ifcx': minor
---

Export IFCX files with ifcx-param data as IFC4 and IFC4.3.

`exportParametricIfcx` in `@ifc-lite/create` writes product types, occurrences, stored geometry, placements and the spatial structure, with the same GlobalIds in every export, and reports everything it leaves out. Properties, catalogue entries, ports, materials and classifications are not written yet, and are reported. `readExportScene` in `@ifc-lite/ifcx` reads the content for it. The IFCX reader now also recognises a type node of a `StandardCase` class, such as `IfcWallStandardCase`, and no longer draws it as an element. That is a node which another one inherits as its type, or which has `ifcxparam::row` or `ifcxparam::catalog` and no type of its own.
