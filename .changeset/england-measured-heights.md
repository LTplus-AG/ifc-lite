---
"@ifc-lite/site-context": minor
---

Buildings in England whose source states no height can be measured instead of estimated. `loadEnglandSurface` reads the Environment Agency's first-return surface model in byte ranges, and `contextSnapshotFromFootprintIntermediate` takes it as `surface`: the height is the median of the surface inside the outline, less the ground. Measured buildings have the `height_provenance` `measured-surface-model`; stated heights stay as they are, and outlines that cannot be measured are estimated as before and say why. The snapshot counts both and credits the survey.
