---
"@ifc-lite/renderer": major
---

The renderer skips meshes with invalid placed origins and warns once per append. A placed origin is the mesh origin after model translation. The warning covers NaN, infinite, and out-of-float32-range origin coordinates. Other meshes in the same append or streamed chunk still draw. Frame selection rejects out-of-range bounding-box centre frames, and model bounds exclude meshes with invalid placed origins.

This changes frame admission for callers of `Scene.appendToBatches`: an invalid placed origin is refused even when local vertices offset it enough to yield a finite alternate frame.
