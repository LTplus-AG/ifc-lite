---
"@ifc-lite/drawing-2d": minor
---

A mesh that crosses the plan cut, such as a stair or ramp flight, is now split at the cut when its footprint is outlined: the part below the cut is drawn solid and the part above it dashed, as the bounded projection depth already did. Previously the whole footprint of a crossing mesh was drawn solid unless `clipProjectionBands` was set. With `clipProjectionBands`, an outlined part above the cut was still drawn solid at cut heights with no exact float32 value, such as 1.3 m; that is fixed too. `outlineToProjectionLines` takes an optional `side` for a mesh already clipped to one side of the cut. (#12652)
