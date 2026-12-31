---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Preserve a wall's thickness when the extrusion placement brings a distant profile back near the origin. This also covers tapered extrusions and walls with openings through their whole height, and keeps a failed bounded cut at the end face from leaving a thin skin.
