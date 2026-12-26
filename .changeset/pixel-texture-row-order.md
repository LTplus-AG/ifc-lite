---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Textures stored as pixels in the file (`IfcPixelTexture`) are no longer drawn upside down. IFC lists their rows from bottom to top, and they were read from top to bottom. PNG and JPEG textures were already right.
