---
"@ifc-lite/wasm": patch
---

Geometry: extrusions refuse a depth or profile point the f32 mesh cannot hold (NaN, infinite, or past `f32::MAX`); side walls stay outward-facing at survey-scale profile coordinates; tapered extrusions keep correctly facing walls for a loop that collapses to a point at either end and for pinched edges, keep every corner of a loop lofted to a collapsed loop with more vertices, and refuse loops whose perimeter, or output, is not finite; the near-coplanar facet weld and post-cut vertex canonicalization no longer let NaN vertices overwrite or alias finite ones, and the weld anchors only on finite vertices its facets use; and a retained prism accepts a direction whose squared length overflows.
