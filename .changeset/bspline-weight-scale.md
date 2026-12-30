---
"@ifc-lite/wasm": patch
---

Rational B-spline curves and surfaces now scale active weighted basis products per evaluation point by a power of two, preventing overflow on extreme weights near `f64::MAX` and underflow on uniformly tiny weights while preserving exact rational ratios and surface partial derivatives.
