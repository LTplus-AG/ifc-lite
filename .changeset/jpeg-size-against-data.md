---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A JPEG texture inside an IFC file is now checked against its real data before memory is reserved for it, as PNG textures already are. If the two do not fit together, or there is not enough memory, the element is drawn without its texture.
