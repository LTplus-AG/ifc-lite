---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Entities edited in memory are read from their edited values. Points, directions, tessellated shapes, styles, materials, openings, fillings, the model's origin, context precision, true north and the site's location were sometimes read from the file's old record instead.
