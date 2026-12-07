---
"@ifc-lite/export": patch
---

Report spatial containers (`IfcProject`, `IfcSite`, `IfcBuilding`, `IfcBuildingStorey`, `IfcSpace`, and other shared spatial containers) that unify by GlobalId while their own attributes differ (references compared as positions only) without splitting them, identically in both TypeScript and Rust merged export (#12661).
