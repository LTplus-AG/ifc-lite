---
"@ifc-lite/drawing-2d": patch
---

A mesh that crosses the plan cut, such as a stair or ramp flight, is now split at the cut when its footprint is outlined: the part below the cut is drawn solid and the part above it dashed, as the bounded projection depth already did. Previously the whole footprint of a crossing mesh was drawn solid unless `clipProjectionBands` was set. (#12652)
