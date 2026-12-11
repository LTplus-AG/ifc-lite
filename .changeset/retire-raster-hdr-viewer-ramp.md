---
"@ifc-lite/viewer": patch
---

Retire the experimental viewer HDR URL flag. The viewer uses SDR raster rendering, including for Gaussian splats. The renderer SDK still supports explicit HDR opt-in with exposure and tone-mapping controls.
