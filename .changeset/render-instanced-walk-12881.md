---
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

Add zero-copy instanced geometry traversal (`iterateFlatMeshData` / `iterateInstancedPieces`) to `SceneContents` and use it in Render mode scene collection so Render rebuilds transform template-local geometry directly instead of materializing transient world-space copies of every instance (#12881).
