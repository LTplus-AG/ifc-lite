---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Triangulated face sets load a little faster: their index list is read once instead of twice. The meshes are unchanged.
