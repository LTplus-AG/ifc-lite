---
"@ifc-lite/wasm": patch
---

Geometry: extrusions refuse a NaN or infinite depth; side walls stay outward-facing at survey-scale profile coordinates; tapered extrusions keep correctly facing walls for a loop that collapses to a point at either end and for pinched edges, and refuse loops whose perimeter, or output, is not finite; the near-coplanar facet weld and post-cut vertex canonicalization no longer let NaN vertices overwrite or alias finite ones; and a retained prism accepts a direction whose squared length overflows.
