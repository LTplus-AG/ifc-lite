---
"@ifc-lite/parser": patch
---

`extractAllEntityAttributes` names IFC2X3 records in the IFC2X3 layout. Classes where IFC4 inserted attributes read under the wrong names before: an IFC2X3 `IfcTask` reported its status as `LongDescription` and its work method as `Status`. The IFC2X3 slots that hold what IFC4 calls `PredefinedType` (`ShapeType` on roofs, stairs and ramps, `InteriorOrExteriorSpace`, proxy `CompositionType`, `OperationType`, `WorkControlType`) are also reported as `PredefinedType`, so lens filters and IDS predefined-type checks match as before. Slots that only sat where IFC4 has `PredefinedType` (e.g. `IfcReinforcingBar.BarRole`) no longer report as one, and `IfcCostSchedule` reads its real `PredefinedType`.
