---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

Downgrading IFC4X3 concrete facilities (`IfcBridge`, `IfcRoad`, `IfcRailway`, `IfcMarineFacility`) to IFC4 or IFC2X3 now reconciles attributes by name into the 12-attribute `IfcBuilding` layout instead of leaving the source `PredefinedType` enum in `ElevationOfRefHeight` and omitting `ElevationOfTerrain` and `BuildingAddress`. Shared `GlobalId`–`CompositionType` attributes (preserving `ObjectType` unchanged) and relationships survive, target-only elevation and address slots are written `$` (allowing IFC2X3 required-slot fills such as `CompositionType` to run on the full record), and populated dropped `PredefinedType` values are reported through export warnings, Rust `attribute_values_dropped`, and `analyzeConversionLoss`.
