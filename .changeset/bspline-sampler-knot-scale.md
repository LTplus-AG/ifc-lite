---
"@ifc-lite/wasm": patch
---

B-spline edges retain interior samples on tiny knot ranges. The sampler also checks for corners and bends in short knot spans, preserving them within the edge segment budget. An S-shaped span whose middle lies on its chord is refined too, so a wave no longer turns into a zigzag. When too many potential corners need testing, it can fall back to uniform sampling.
