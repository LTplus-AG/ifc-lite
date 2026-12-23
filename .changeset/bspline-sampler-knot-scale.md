---
"@ifc-lite/wasm": patch
---

B-spline edges retain interior samples on tiny knot ranges. The sampler also checks for corners and bends in short knot spans, preserving them within the edge segment budget. An edge whose sampling a knot breaks shares that budget out by parameter length, so parts of it can come out coarser than before. A span whose middle happens to lie on its chord, as on a wave, is checked at further points before it counts as straight. A sample that gives its place to a nearby corner is kept when the curve bends there. When too many potential corners need testing, it can fall back to uniform sampling. Rational curves whose weights are so large or so small that their sums leave the range of a double now draw the shape the file describes; they collapsed onto the origin.
