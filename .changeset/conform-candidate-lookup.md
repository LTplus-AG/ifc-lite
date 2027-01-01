---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Less work when a face with many holes, or a surface left in many triangles, is matched against its neighbours after openings are cut. The points to match are now looked up by position instead of all being read for every vertex and every edge. The resulting geometry does not change.
