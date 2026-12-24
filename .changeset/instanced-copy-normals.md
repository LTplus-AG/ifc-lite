---
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": patch
"@ifc-lite/cache": patch
"@ifc-lite/viewer": patch
---

Copies of a repeated shape that are stretched unevenly keep correct normals when the viewer works from the meshes it holds: in the GLB and KMZ export, the world view and the photoreal view. A slanted face stretched 3 x 0.2 could come out with a normal up to 82 degrees off, so other programs shaded it wrongly.

New entry point `@ifc-lite/geometry/linear-map` with `normalMap`, `transformNormals` and `linearDeterminant`, shared by the scene, the photoreal view and the GLB reader.
