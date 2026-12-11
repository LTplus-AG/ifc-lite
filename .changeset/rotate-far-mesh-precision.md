---
"@ifc-lite/viewer": patch
---

Rotating a model no longer distorts elements stored far from the render-frame zero. A mesh whose stored horizontal coordinates exceed 1 km (an IFCX model at georeferenced coordinates, for example) has its horizontal centre moved into its double-precision origin before the turn, so its vertices are rounded to f32 as small offsets rather than at a magnitude where one f32 step is centimetres. A zero angle still restores the original vertices and drops the origin again.
