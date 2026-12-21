---
"@ifc-lite/wasm": patch
---

Geometry: smooth normals leave out triangles with a NaN or infinite position instead of spreading NaN to their neighbours' normals; the polygonal half-space difference check refuses results with non-finite positions and no longer rejects one `f32` rounding step at large site offsets; consolidation treats a NaN ring as noise, keys its kept sub-results on unit scale and use, and drops duplicate fold-support work.
