---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

In a file in metres, an opening cut (`subtract_mesh`, `subtract_mesh_many`, and `IfcOpeningElement` voids) and a sub-15 µm strip left by a box or bounded half-space cut no longer lose or tear open the strip beside the cut when it ends up to 0.13 mm before the wall's end.
