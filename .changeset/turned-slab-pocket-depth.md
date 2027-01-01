---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Blind openings in rotated slabs now keep their authored depth when the opening’s bounding box overlaps a nearby hole. This fixes a 150 mm recess that was cut 210 mm deep.
