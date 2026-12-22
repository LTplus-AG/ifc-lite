---
"@ifc-lite/wasm": patch
---

Cutting several touching voids out of one solid no longer depends on their order. A void outside the solid that touches its face, next to one inside that is flush with the same face, could leave that face standing, so the result was open and its volume too large. A union of voids that touch along an edge also no longer changes how very thin overlaps of the other voids are treated.
