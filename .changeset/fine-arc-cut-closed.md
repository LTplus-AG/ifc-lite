---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Geometry: a wall cut along an arc that is written as many short segments now comes back closed. Merging the flat faces after the cut could leave fine gaps, up to 5 µm wide. Such a cut now keeps its unmerged triangles, so it can have about twice as many.
