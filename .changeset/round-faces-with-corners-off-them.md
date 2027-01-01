---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

A cylindrical face of an `IfcAdvancedBrep` whose farthest edge point lies 0.1 to 0.51 mm off its cylinder now takes the points of its edges where the file puts them, as the flat face beside it does. Solids with such corners are closed there. Where the inside of such a solid then meets its outside in one straight edge, a flat face that the file gives the wrong way round is still turned: only an edge of a flat face that more than two triangles use keeps it as it is.
