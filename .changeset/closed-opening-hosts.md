---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Keep wall and lining meshes closed when a sampled arc meets a straight profile edge or merging the faces of a Boolean cut would open a thin seam. Preserve the opening and the original wall thickness.
