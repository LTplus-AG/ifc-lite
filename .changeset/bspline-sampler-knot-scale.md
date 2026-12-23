---
"@ifc-lite/wasm": patch
---

B-spline edges retain interior samples on tiny knot ranges. The sampler also checks for corners and bends in short knot spans, preserving them within the edge segment budget. An edge whose sampling a knot breaks shares that budget out by parameter length, so parts of it can come out coarser than before. A span whose middle happens to lie on its chord, as on a wave, is checked at further points before it counts as straight. A sample that gives its place to a nearby corner is kept when the curve bends there. When too many potential corners need testing, it can fall back to uniform sampling. Rational curves and surfaces now draw the shape the file describes whatever the size of their weights: sums beyond the range of a double collapsed onto the origin, and a control point with a weight about 1e10 times the others' was left out near the end of its range. Points of ordinary rational curves and surfaces can move by about 1e-10 of their size.
