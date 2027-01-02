---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Fix bodies cut by a bounded, tilted plane (`IfcPolygonalBoundedHalfSpace`) whose outline is drawn far from the origin. Rounding could turn the ends of the cutting body inwards, and the cut came out wrong.
