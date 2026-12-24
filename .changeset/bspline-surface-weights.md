---
"@ifc-lite/wasm": patch
---

Rational B-spline surfaces no longer depend on the size of their weights, only on the ratios between them. Weights near the largest number a file can hold gave a face without usable points, very small ones drew it at the origin, and a control point with a huge weight was left out where its share before weighting was tiny. Surfaces with ordinary weights keep their shape, and surfaces without weights keep every bit.
