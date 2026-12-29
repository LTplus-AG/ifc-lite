---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

A slab or wall whose openings leave its faces split at different points along a shared edge now comes out closed in more cases. A slab with a BREP body and three round shafts had 40 open edges at low quality; the missing points are now added to the other side of each edge.
