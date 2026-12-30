---
"@ifc-lite/drawing-2d": patch
---

Speed up hidden-line checks for curved outlines on large meshes by skipping groups of projected triangles that cannot overlap the outline. Preserve triangle order and visibility along shared edges.
