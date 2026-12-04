---
"@ifc-lite/renderer": patch
---

The renderer skips meshes with invalid placed origins and warns once per append. A placed origin is the mesh origin after model translation. The warning covers NaN, infinite, and out-of-float32-range origin coordinates. Other meshes in the same append or streamed chunk still draw. Frame selection rejects out-of-range bounding-box centre frames, and model bounds exclude meshes with invalid placed origins.
