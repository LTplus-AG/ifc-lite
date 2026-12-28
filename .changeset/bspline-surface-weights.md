---
"@ifc-lite/wasm": patch
---

Rational B-spline curves and surfaces no longer depend on the size of their weights, only on the ratios between them. Weights near the largest number a file can hold gave a face or edge without usable points or drew points at the origin, very small ones drew a face at the origin, and a control point with a huge weight was left out where its share before weighting was tiny. A curve trimmed between two points finds them at such weights too. Ordinary weights keep the shape, and curves and surfaces without weights keep every bit.
