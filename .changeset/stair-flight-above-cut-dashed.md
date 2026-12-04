---
"@ifc-lite/drawing-2d": patch
---

A stair or ramp mesh that crosses the plan cut (IfcStair, IfcStairFlight, IfcRamp, IfcRampFlight) is now split at the cut when its footprint is outlined: the part below the cut is drawn solid and the part above it dashed, as the bounded projection depth already did. Previously the whole footprint of a crossing stair or ramp mesh was drawn solid unless `clipProjectionBands` was set. (#12652)
