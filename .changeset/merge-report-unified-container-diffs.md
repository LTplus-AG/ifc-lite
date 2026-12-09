---
"@ifc-lite/export": patch
---

Report spatial containers (`IfcProject`, `IfcSite`, `IfcBuilding`, `IfcBuildingStorey`, `IfcSpace`, and other shared spatial containers) that unify by GlobalId while their own attributes differ (references compared as positions only) without splitting them, identically in both TypeScript and Rust merged export (#12661). The warning names every such container and compares the same content keys as other repeated GlobalIds, so containers merged across schemas or length units are checked after conversion into the target schema and primary units (#12720).
