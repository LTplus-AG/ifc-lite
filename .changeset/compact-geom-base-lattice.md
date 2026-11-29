---
"@ifc-lite/wasm": patch
---

`MeshCollection.encodeCompact` writes every record on the base lattice (2^-10 m), the one the renderer's quantized batches use. A mesh too wide for its window used to move to a 2 mm lattice, and one the 1 mm lattice collapses or crumples moved to a finer one. The f32 path draws neither of those positions, so compact geometry showed such meshes up to 1 mm off: long walls on Office_A, ISSUE_098 and ISSUE_129, and skolebygg's section view. Those meshes are now refused and reach the renderer with their source positions, so the bucket path judges them as it does with compact geometry off. The record format and the renderer's reading of older rows are unchanged.
