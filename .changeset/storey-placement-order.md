---
"@ifc-lite/create": minor
---

Order storeys and compute floor-to-floor spacing in `readStoreyInventory`, `storeyNeighbour`, `storeySpacingAbove`, `summarizeStoreys`, `setTopConstraintInStore`, `applyNewElementTop`, and `planStoreyLevelEdit` from composed placement-chain IFC Z (`StoreyRecord.placementElevation`) via `storeyPlanFrame`, falling back per building to `IfcBuildingStorey.Elevation` whenever any storey in that building lacks a usable placement while keeping `StoreyRecord.elevation` on `Elevation` for display labels and `Elevation` writes.
