---
"@ifc-lite/renderer": patch
---

Raster temporal anti-aliasing reuses its resolve bind group for each history target instead of creating a new one every frame. The jitter offsets and the clip-space jitter are now defined once and shared by the main and relative-to-eye matrices.
