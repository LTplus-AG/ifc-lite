---
"@ifc-lite/wasm": patch
---

Geometry: read a mapped item's Axis2 the same way at every magnitude. An `IfcCartesianTransformationOperator` whose Axis2 ratios were large (from about `1E10`) and nearly parallel to Axis1 flattened or skewed the mapped geometry, because rounding left by the projection was taken as the Y direction. Mirrors authored with very small Axis2 ratios (up to `1E-6`) are no longer dropped, and a 2D operator with only a very small Axis2 (up to `1E-9`) takes its frame from it.
