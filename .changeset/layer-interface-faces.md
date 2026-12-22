---
"@ifc-lite/wasm": patch
---

In a wall with material layers, the back of a recess that is exactly as deep as a layer now has the material behind it. Both neighbouring layers used to draw that face, so the back could show the wrong material and its area counted twice.
