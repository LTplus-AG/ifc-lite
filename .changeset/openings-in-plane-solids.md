---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Openings in an `IfcAdvancedBrep` that a file gives as a second filled face are now also cut in solids without a cylindrical or revolved face, such as window frames written by Revit. The previous release did not cut those. The frames were drawn as solid panels in front of the glass. Their volumes fall: by 89 % over the affected parts of one test model (75.4 to 8.6 m³) and by 67 % in another (13.2 to 4.4 m³). A solid that can be read both ways, with an opening or with a second body inside, now keeps its filled face, also where it has round faces.
