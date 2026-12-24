---
'@ifc-lite/geometry': patch
'@ifc-lite/viewer': patch
---

Repeated parts no longer stand about 10 km away from the rest of a model. This happened when most of a model lies near zero and some of it more than about 20 km away: the walls were shifted to the middle, and repeated parts such as identical columns were not. `CoordinateHandler.processInstancedShards` now shifts the occurrences in place, and the new `processGpuParametricBlobs` does the same for GPU-parametric items.
