---
"@ifc-lite/renderer": patch
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": minor
---

Compact geometry (`compactGeom`, off by default) shades faces on the same side as the f32 path, across hard edges too. A welded vertex used to store the sum of its corners' normals. The renderer orients a face by that normal wherever its screen-space derivatives are unreliable, so faces next to a hard edge could light from the wrong side. Each record now stores one authored corner normal, and its low bit says whether the triangles that vertex leads take that normal alone or interpolate it. Triangles keep their corner order, so depth ties between coincident faces fall as on the f32 path, and each triangle's first corner leads it. When that corner's shared vertex cannot lead a flat triangle, the corner draws from a vertex of its own. Smooth corners weld only with corners that store the same normal.

Payloads from this encoder carry `normalModes`. Pages of older payloads keep reading their records as welded sums. `MeshCollection.encodeCompact(cellSize, format)` writes records only for a caller that asks for this format (2): a call without it, as an older `@ifc-lite/geometry` makes, now returns an empty batch and leaves the meshes on the f32 path instead of handing it records it would misread. A host that turns compact geometry on needs `@ifc-lite/renderer` and `@ifc-lite/geometry` from this release together. Nothing changes with compact geometry off: only full-detail draws of pages with `normalModes` pass first instance 1, which is the signal the shader reads.
