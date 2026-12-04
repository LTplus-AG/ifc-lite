---
"@ifc-lite/renderer": patch
---

A mesh whose placed origin cannot cross the f32 GPU boundary (NaN, infinite, or past f32 range) is now skipped with a warning instead of making `appendToBatches` throw. The throw discarded every other mesh in the same append, including a whole streamed chunk. Frame resolution no longer accepts an out-of-range bbox-centre frame, and model bounds leave such meshes out.
