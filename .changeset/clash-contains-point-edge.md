---
"@ifc-lite/clash": patch
"@ifc-lite/spatial": patch
"@ifc-lite/wasm": patch
---

Clash detection counts one crossing where its inside test meets an edge between two triangles. Before, the ray could count both triangles or neither, and a point inside a solid was then taken for outside. Both clash engines use the same new rule. `BVH.raycast` now also returns a box whose edge the ray meets within rounding.
