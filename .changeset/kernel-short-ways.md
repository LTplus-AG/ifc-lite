---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Cutting solids with many faces takes less work. The kernel looks up which face lies under a triangle in its search tree instead of going through all faces, and no longer computes signs that are known from the way a point is made. The results don't change, nor does the work that counts towards the limit (#16102).
