---
"@ifc-lite/wasm": patch
---

B-spline curve edges follow their curve when the knot vector's range is small or its spans are uneven. A curve whose whole parameter range is tiny (for example knots 0 to 0.000001) no longer collapses to a straight chord. The sampler no longer steps over a knot where the curve may turn a corner, or over a short knot span where the curve bends, so such corners and bends are no longer cut off. Each edge stays within its segment cap. Curves with no corner knot and no bending short span are sampled exactly as before.
