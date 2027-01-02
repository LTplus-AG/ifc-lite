---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Keep faces pointing outward when the engine rebuilds repeated IFC parts from a stored shape or packs them into tiles. This fixes incorrect shading and negative signed volumes, including on mirrored copies.
