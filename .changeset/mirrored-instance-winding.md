---
"@ifc-lite/wasm": patch
---

Mirrored copies of a repeated type keep their triangles and normals facing the same way when the type is drawn as instances. The copies shared one template with the ordinary ones, so once such a copy was turned into a mesh of its own, for export, zones or clash, its triangles faced against its normals. Mirrored and ordinary copies now get a template each. In a browser batch either side is instanced from eight copies on, and a side with fewer is delivered as ordinary meshes.
