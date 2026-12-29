---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Annotation lines and the outlines of section caps are now cut by the section planes and the clip box on Apple GPUs. Before, they were drawn whole there. Their fills, the model, its shadows, point clouds and picking were not affected.
