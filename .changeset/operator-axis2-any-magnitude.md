---
"@ifc-lite/wasm": patch
---

Geometry: read a mapped item's Axis2 the same way at every magnitude. An `IfcCartesianTransformationOperator` whose Axis2 ratios were large (from about `1E10`) and nearly parallel to Axis1 flattened or skewed the mapped geometry, because rounding left by the projection was taken as the Y direction. Mirrors authored with very small Axis2 ratios (up to `1E-6`) are no longer dropped, and a 2D operator with only a very small Axis2 (up to `1E-9`) takes its frame from it. When Axis1 lies along a coordinate axis, an Axis2 that is almost parallel to it but tilted even slightly to the mirrored side, such as `(1.,-1.E-7,0.)` with the default axes, is now read as a mirror at ordinary size too; before, a tilt up to `1E-6` was ignored. That includes a tilt that an exporter's rounding wrote, such as `(1.,-6.123E-17,0.)`. An item whose Axis1 is almost parallel to its Axis3 no longer gets a slightly skewed Y axis.
