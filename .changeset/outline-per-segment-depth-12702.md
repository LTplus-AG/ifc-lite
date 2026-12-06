---
"@ifc-lite/drawing-2d": patch
---

Sample per-segment nearest kept-half surface depth from the source mesh in `outlineToProjectionLines` instead of assigning one element-wide nearest extent to every contour edge, so sloped members behind an occluder (such as roof rafters beneath a roof slab) are classified as hidden rather than solid.
