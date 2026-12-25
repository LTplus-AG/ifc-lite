---
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": patch
"@ifc-lite/cache": patch
"@ifc-lite/viewer": patch
---

The scene, the photoreal view and the GLB reader now turn the normals of a repeated shape with the same code: the new entry point `@ifc-lite/geometry/linear-map` with `normalMap`, `transformNormals` and `linearDeterminant`. `instanceNormalMatrix` of `@ifc-lite/renderer` is that `normalMap`. Tests write unevenly stretched and mirrored copies as GLB, read them back and check every normal.
