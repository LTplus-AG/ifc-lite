---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Walls and slabs that are closed in the file are still closed when their openings are cut. The cleanup before the cut removed triangles thinner than 0.015 mm even where a neighbouring face needed them, so some elements with openings came out with fine cracks.
