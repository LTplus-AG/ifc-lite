---
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": patch
"@ifc-lite/cache": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

Mirrored copies of a repeated shape no longer come out inside out where the viewer works from the meshes it holds: in the IFCX, GLB and KMZ exports, the world view and the photoreal view. Solar analysis reads from the order of the triangles which faces look up, so it could take the wrong side of such a copy.

The engine now hands over every repeated shape in the order of the shape itself and says so with a mark at the end of the instanced shard. A mirrored copy is turned over when that mark is present. A copy squeezed so flat that its stored matrix no longer says whether it mirrors is handed over as a mesh of its own. Models stored in the browser by an earlier version have no mark and behave as before until they are read from the file again.

`decodeInstancedShard` reports the mark as `ownOrder`, and `encodeInstancedShard` writes it with `{ ownOrder: true }`. `Scene.iterateInstancedPieces()` yields `indices` in the order of the occurrence. `@ifc-lite/geometry/linear-map` also has `reverseTriangles`.
