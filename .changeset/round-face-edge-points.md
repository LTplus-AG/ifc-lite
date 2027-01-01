---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Caps, flat sides and round faces of an `IfcAdvancedBrep` now meet without open slits: cylindrical and revolved faces step at the points of their own edges, and vertical edges keep the same points on both sides. The arcs of such a solid take the finer steps its round faces had, so it stays as round as before. A solid whose file puts two plane faces on top of each other keeps the even steps it had. A single cylindrical or revolved face above 262,144 vertices or 524,288 triangles is left out and reported.
