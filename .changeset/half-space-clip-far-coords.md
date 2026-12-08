---
"@ifc-lite/drawing-2d": patch
---

The half-space clip behind projection bands, plan-cut splitting and the sectioned 3D-view PDF sizes its on-plane tolerance from the coordinates the plane reads, not the largest coordinate on any axis. A mesh stored at x = 500000 got a 0.12 m tolerance against a plan, so a slab 5 cm above the cut was also drawn in the visible band and a slab crossing the cut kept its part below the cut in the overhead band. On an axis plane the tolerance is never looser than before.
