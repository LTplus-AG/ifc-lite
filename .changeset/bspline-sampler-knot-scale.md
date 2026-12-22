---
"@ifc-lite/wasm": patch
---

B-spline edges retain interior samples on tiny knot ranges. The sampler also checks for corners and bends in short knot spans, preserving them within the edge segment budget. A span whose middle happens to lie on its chord, as on a wave, is checked at further points before it counts as straight. When too many potential corners need testing, it can fall back to uniform sampling.
