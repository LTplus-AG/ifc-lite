---
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": patch
---

An element with an embedded picture (`IfcBlobTexture`) keeps the picture when it is re-meshed after an edit: the re-mesh worker waits for the PNG/JPEG decoder, which now loads on demand. The console warning tells a decoder that is still loading from one that is not available.
