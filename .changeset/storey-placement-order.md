---
"@ifc-lite/create": minor
---

Order storeys and compute floor-to-floor spacing in `readStoreyInventory`, `storeyNeighbour`, `storeySpacingAbove`, `summarizeStoreys`, `suggestStorey`, `setTopConstraintInStore`, `applyNewElementTop`, `planStoreyLevelEdit`, `planAttachmentBindings`, and `planStairRefit` from composed placement-chain IFC Z (`StoreyRecord.placementElevation`) via `storeyPlanFrame`. Each building falls back as a whole to `IfcBuildingStorey.Elevation` whenever any storey in that building lacks a usable placement or when distinct `Elevation` levels (> 1 mm) collapse onto one shared placeholder placement Z (< 0.1 mm), while keeping `StoreyRecord.elevation` on `Elevation` for display labels and `Elevation` writes.
