---
"@ifc-lite/wasm": patch
---

B-spline curves and surfaces no longer depend on the scale of their knots. Knot ranges or spans shorter than 1e-10 (1e-6 for a surface) collapsed onto the origin or the start of the range; they now draw the shape the file describes. Curves with knots of ordinary size keep their points. A surface whose knot range is shorter than 1 now ends closer to its true edge, so its last row and column of points can move slightly.
