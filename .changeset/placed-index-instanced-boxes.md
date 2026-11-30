---
"@ifc-lite/spatial": minor
---

`buildSpatialIndexAsync` takes an optional third argument: entries whose world box is already known (`MeshWithBounds`), indexed beside the meshes without reading any geometry. The viewer uses it to put a model's GPU-instanced entities into its placed spatial index from the scene's per-entity boxes, instead of materializing every occurrence as a full mesh to compute the same box.
