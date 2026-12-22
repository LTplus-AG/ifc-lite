---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

2D symbols and fills now follow the `Segments` of an `IfcIndexedPolyCurve`. Arcs, such as door swings, are drawn as arcs instead of two straight lines, outlines that return to their first point are closed (the window frames in Bonsai's plan symbols lost one side), and points that no segment uses are left out. A curve whose segments use an unreadable point or index is not drawn, and neither is a fill with such a curve as its outer boundary.
