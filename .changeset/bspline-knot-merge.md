---
"@ifc-lite/wasm": patch
---

B-spline curves keep the same corners whatever the scale of their knots. Two knots now count as one when the curve hardly moves between them, also where some control points weigh far more than others; before, the distance was fixed for knot ranges above 1, so multiplying all knots by the same factor could change the drawn curve, and a peak between very close knots could be lost.
