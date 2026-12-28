---
"@ifc-lite/wasm": patch
---

B-spline curves keep the same corners whatever the scale of their knots. Two knots now count as one when the curve hardly moves between them, judged by the weights of the control points in play there; before, the distance was fixed for knot ranges above 1, so multiplying all knots by the same factor could change the drawn curve, and a peak between very close knots could be lost. A profile whose curve would lose corners is refused at any scale of its knots, too. Curves with extreme weights can still lose a peak between two very close knots.
