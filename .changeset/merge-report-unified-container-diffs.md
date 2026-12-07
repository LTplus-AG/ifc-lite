---
"@ifc-lite/export": patch
---

Report spatial containers (`IfcProject`, `IfcSite`, `IfcBuilding`, `IfcBuildingStorey`, `IfcSpace`, and other shared spatial containers) that unify by GlobalId while their own attributes differ (references compared as positions only) without splitting them, identically in both TypeScript and Rust merged export (#12661). The warning names every such container and compares only models with the same source schema and compatible source length units; containers merged across schemas or incompatible units are not checked.
