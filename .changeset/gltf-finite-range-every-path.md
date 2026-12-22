---
"@ifc-lite/wasm": major
---

`exportGlb` now throws an error starting with `SERIALIZATION_FAILED` where it used to return a GLB, for a model whose elements sit so far apart (about 1e39 m) that a baked position or an instanced occurrence matrix leaves the 32-bit float range. Such GLBs carried `null` accessor bounds or node matrices, which the glTF schema rejects. This holds for models of every size, including the 64 MB+ ones that take the bounded path. glTF export also returns `TOO_LARGE` instead of panicking when its binary buffer passes 4 GiB.
