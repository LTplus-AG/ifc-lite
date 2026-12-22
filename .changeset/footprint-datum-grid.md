---
"@ifc-lite/site-context": minor
"@ifc-lite/viewer": patch
"@ifc-lite/cli": patch
---

Worldwide building footprints now stand in the right place for models in a national grid that needs a datum grid, such as RD New (EPSG:28992) or the British National Grid (EPSG:27700). Before, they were drawn with an approximate shift: about 170 m off in Amsterdam and 2 m in London. The viewer loads the datum grid, and refuses the layer with a reason when the grid is not available.

`contextSnapshotFromFootprintIntermediate`, `createElevationGridSampler` and `readTerrainGround` take an optional CRS engine that can load the grid. Without one they refuse such a target instead of approximating it. `ifc-lite site-context --import-footprints` runs offline and refuses it too; use a UTM zone there.
