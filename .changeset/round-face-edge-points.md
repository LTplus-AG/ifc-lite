---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Cylindrical and revolved faces of an IfcAdvancedBrep now step through each rim's own boundary angles and each vertical generator's own heights with linear strip stitching and checked allocation bounds, so caps, flat sides, and round faces meet without open slits or unmatched vertices.
