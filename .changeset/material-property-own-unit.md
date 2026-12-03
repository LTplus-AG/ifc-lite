---
"@ifc-lite/parser": patch
"@ifc-lite/ids": patch
---

A property inside a material property set (`IfcMaterialProperties`, `IfcExtendedMaterialProperties`) that declares its own `Unit` now reports `unit`, `unitSiScale` and `unitSiOffset`, as a property in an ordinary property set does. IDS therefore compares such a value in its own unit instead of the project unit. Properties without an own unit are returned unchanged.
