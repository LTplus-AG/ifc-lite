---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

GLB files exported from loaded meshes store every shape once, relative to its own origin, with 16-bit indices, and place it through its node. Models far from the origin keep their precision. `parseGLBToMeshData` in `@ifc-lite/export` now uses the reader of `@ifc-lite/cache`: it applies node placement (as `origin` plus turned vertices), reads 16-bit indices and textures, returns every primitive of a mesh, and refuses files that reader refuses.
